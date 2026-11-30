/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AudioSourceLeaf } from '../common/editor/project-media-types.ts';
import type { MidiAudioRenderer } from '../common/editor/engine/midi-demand-source.ts';
import { createWavHeader, inspectWavLayout } from '../common/editor/wav.js';
import { tracktionPlaybackWavFormat } from './tracktion-playback-pcm.ts';

export type TracktionMediaSources = ReadonlyMap<string, ReturnType<typeof openTracktionPcmSource>>;
const renderBlockFrames = 8192;
const idleRendererMs = 6000;
const cachedBlockCount = 3;

/** A seekable Float32 WAVE synthesized in bounded blocks from an immutable score. */
export function openTracktionPcmSource(source: AudioSourceLeaf, openRenderer: (startFrame: number) => Promise<MidiAudioRenderer>) {
	const format = tracktionPlaybackWavFormat(source);
	const header = createWavHeader(format);
	const { byteLength } = inspectWavLayout(format);
	const bytesPerFrame = Float32Array.BYTES_PER_ELEMENT * source.channelCount;
	const bytesPerChunk = bytesPerFrame * renderBlockFrames;
	const jumpChunks = Math.max(1, Math.ceil(2 * source.sampleRate / renderBlockFrames));
	const lifetime = new AbortController();
	let renderer: Promise<MidiAudioRenderer> | undefined;
	let idle: ReturnType<typeof setTimeout> | undefined;
	let closing: Promise<void> | undefined;
	const blocks = new Map<number, Uint8Array>();
	let lastRenderedIndex: number | undefined;
	let renderStartFrame = 0;
	return { byteLength, read, close };

	async function read(offset: number, destination: Uint8Array, signal?: AbortSignal): Promise<void> {
		lifetime.signal.throwIfAborted();
		const readSignal = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
		readSignal.throwIfAborted();
		if (!Number.isSafeInteger(offset) || offset < 0 || destination.byteLength > byteLength - offset) {
			throw new RangeError('The requested Tracktion PCM range is outside the source.');
		}
		const prefix = Math.min(destination.byteLength, Math.max(0, header.byteLength - offset));
		if (prefix) destination.set(header.subarray(offset, offset + prefix));
		for (let written = prefix; written < destination.byteLength;) {
			const position = offset + written - header.byteLength;
			const index = Math.floor(position / bytesPerChunk);
			const start = position - index * bytesPerChunk;
			const data = await block(index, readSignal);
			readSignal.throwIfAborted();
			const count = Math.min(data.byteLength - start, destination.byteLength - written);
			if (count <= 0) throw new Error('The Tracktion PCM source ended early.');
			destination.set(data.subarray(start, start + count), written);
			written += count;
		}
	}

	async function block(index: number, signal: AbortSignal): Promise<Uint8Array> {
		const cached = blocks.get(index);
		if (cached) return cached;
		clearTimeout(idle);
		const start = index * renderBlockFrames;
		if (renderer && (start < renderStartFrame || Math.abs((lastRenderedIndex ?? index) - index) > jumpChunks)) {
			blocks.clear();
			await retireRenderer();
		}
		signal.throwIfAborted();
		if (!renderer) {
			renderStartFrame = start;
			renderer = openRenderer(start);
		}
		const frames = Math.min(renderBlockFrames, source.frameCount - start);
		const active = await renderer;
		signal.throwIfAborted();
		const channels = await active.render(start, frames);
		signal.throwIfAborted();
		idle = setTimeout(() => { void retireRenderer().catch(() => undefined); }, idleRendererMs);
		if (channels.length !== source.channelCount || channels.some(plane => plane.length !== frames)) {
			throw new Error('The Tracktion PCM source geometry changed.');
		}
		const bytes = new Uint8Array(frames * bytesPerFrame);
		const interleaved = new DataView(bytes.buffer);
		let offset = 0;
		for (let frame = 0; frame < frames; frame++) for (const plane of channels) {
			const sample = plane[frame]!;
			if (!Number.isFinite(sample)) throw new Error('The Tracktion PCM source contains a non-finite sample.');
			interleaved.setFloat32(offset, sample, true);
			offset += Float32Array.BYTES_PER_ELEMENT;
		}
		if (blocks.size === cachedBlockCount) blocks.delete(blocks.keys().next().value!);
		blocks.set(index, bytes);
		lastRenderedIndex = index;
		return bytes;
	}

	function close(): Promise<void> {
		lifetime.abort(new Error('The Tracktion PCM source is closed.'));
		clearTimeout(idle);
		blocks.clear();
		closing ??= retireRenderer();
		return closing;
	}

	async function retireRenderer(): Promise<void> {
		const current = renderer;
		renderer = undefined;
		const opened = await current?.catch(() => undefined);
		await opened?.close();
	}
}

