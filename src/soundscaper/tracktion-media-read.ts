/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AudioSourceLeaf } from '../common/editor/project-media-types.ts';
import type { MidiAudioRenderer } from '../common/editor/engine/midi-demand-source.ts';
import { openTracktionWavSource } from './tracktion-wav-source.ts';

const renderBlockFrames = 8192;
const advanceBlockFrames = 65_536;
const idleRendererMs = 6000;

/** A seekable Float32 WAVE synthesized in bounded blocks from an immutable score. */
export function openTracktionMidiPcmSource(source: AudioSourceLeaf, openRenderer: (startFrame: number) => Promise<MidiAudioRenderer>,
	{ sourceMode = 'live', prepareFirstBlock = false }: Readonly<{ sourceMode?: 'live' | 'canonical'; prepareFirstBlock?: boolean }> = {}) {
	const canonical = sourceMode === 'canonical';
	const jumpChunks = Math.max(1, Math.ceil(2 * source.sampleRate / renderBlockFrames));
	let renderer = prepareFirstBlock ? openRenderer(0) : undefined;
	void renderer?.catch(() => undefined);
	let idle: ReturnType<typeof setTimeout> | undefined;
	let lastRenderedIndex = prepareFirstBlock ? 0 : undefined;
	let renderStartFrame = 0;
	let renderedUntil = 0;
	return openTracktionWavSource(source, renderBlockFrames, async ({ index, start, frames }, signal, resetCache, reportAdvance) => {
		clearTimeout(idle);
		if (!canonical && renderer && (start < renderStartFrame || Math.abs((lastRenderedIndex ?? index) - index) > jumpChunks)) {
			resetCache();
			await retireRenderer();
		}
		signal.throwIfAborted();
		if (!renderer) {
			renderStartFrame = canonical ? 0 : start;
			renderedUntil = renderStartFrame;
			renderer = openRenderer(renderStartFrame);
		}
		const active = await renderer;
		signal.throwIfAborted();
		if (canonical) {
			if (!active.advance) throw new Error('The Tracktion MIDI source cannot advance through its score.');
			if (start < renderedUntil) { await active.advance(0); renderedUntil = 0; }
			// Keep advancing the original synth state in bounded work, without transferring discarded PCM.
			while (renderedUntil < start) {
				signal.throwIfAborted();
				const until = Math.min(start, renderedUntil + advanceBlockFrames);
				await active.advance(until);
				renderedUntil = until;
				reportAdvance?.();
			}
		}
		signal.throwIfAborted();
		const channels = await active.render(start, frames);
		renderedUntil = start + frames;
		signal.throwIfAborted();
		idle = setTimeout(() => { void retireRenderer().catch(() => undefined); }, idleRendererMs);
		lastRenderedIndex = index;
		return channels;
	}, () => {
		clearTimeout(idle);
		return retireRenderer();
	});

	async function retireRenderer(): Promise<void> {
		const current = renderer;
		renderer = undefined;
		const opened = await current?.catch(() => undefined);
		await opened?.close();
	}
}

