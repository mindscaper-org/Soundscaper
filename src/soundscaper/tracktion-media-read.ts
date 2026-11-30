/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AudioSourceLeaf } from '../common/editor/project-media-types.ts';
import type { MidiAudioRenderer } from '../common/editor/engine/midi-demand-source.ts';
import { openTracktionWavSource } from './tracktion-wav-source.ts';

const renderBlockFrames = 8192;
const idleRendererMs = 6000;

/** A seekable Float32 WAVE synthesized in bounded blocks from an immutable score. */
export function openTracktionMidiPcmSource(source: AudioSourceLeaf, openRenderer: (startFrame: number) => Promise<MidiAudioRenderer>,
	prepareFirstBlock = false) {
	const jumpChunks = Math.max(1, Math.ceil(2 * source.sampleRate / renderBlockFrames));
	let renderer = prepareFirstBlock ? openRenderer(0) : undefined;
	void renderer?.catch(() => undefined);
	let idle: ReturnType<typeof setTimeout> | undefined;
	let lastRenderedIndex = prepareFirstBlock ? 0 : undefined;
	let renderStartFrame = 0;
	return openTracktionWavSource(source, renderBlockFrames, async ({ index, start, frames }, signal, resetCache) => {
		clearTimeout(idle);
		if (renderer && (start < renderStartFrame || Math.abs((lastRenderedIndex ?? index) - index) > jumpChunks)) {
			resetCache();
			await retireRenderer();
		}
		signal.throwIfAborted();
		if (!renderer) {
			renderStartFrame = start;
			renderer = openRenderer(start);
		}
		const active = await renderer;
		signal.throwIfAborted();
		const channels = await active.render(start, frames);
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

