/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AudioSourceLeaf } from '../common/editor/project-media-types.ts';
import { createWavHeader, inspectWavLayout } from '../common/editor/wav.js';
import { tracktionPlaybackWavFormat } from './tracktion-playback-pcm.ts';

export interface TracktionPcmSource {
	readonly byteLength: number;
	read(offset: number, destination: Uint8Array, signal?: AbortSignal, reportAdvance?: () => void): Promise<void>;
	close(): Promise<void>;
}

export type TracktionMediaSources = ReadonlyMap<string, TracktionPcmSource>;

interface SourceBlock {
	readonly index: number;
	readonly start: number;
	readonly frames: number;
}

const cachedBlockCount = 3;

/** Expose canonical Float32 WAVE bytes in small ranges, independently of the PCM producer. */
export function openTracktionWavSource(source: AudioSourceLeaf, blockFrames: number,
	readBlock: (block: SourceBlock, signal: AbortSignal, resetCache: () => void, reportAdvance?: () => void) => Promise<readonly Float32Array[]>,
	release: () => Promise<void>): TracktionPcmSource {
	const format = tracktionPlaybackWavFormat(source);
	const header = createWavHeader(format);
	const { byteLength } = inspectWavLayout(format);
	const bytesPerFrame = Float32Array.BYTES_PER_ELEMENT * source.channelCount;
	const bytesPerChunk = bytesPerFrame * blockFrames;
	const lifetime = new AbortController();
	const blocks = new Map<number, Uint8Array>();
	let closing: Promise<void> | undefined;
	const resetCache = () => blocks.clear();
	return { byteLength, read, close };

	async function read(offset: number, destination: Uint8Array, signal?: AbortSignal, reportAdvance?: () => void): Promise<void> {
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
			const data = blocks.get(index) ?? await block(index, readSignal, reportAdvance);
			readSignal.throwIfAborted();
			const count = Math.min(data.byteLength - start, destination.byteLength - written);
			if (count <= 0) throw new Error('The Tracktion PCM source ended early.');
			destination.set(data.subarray(start, start + count), written);
			written += count;
		}
	}

	async function block(index: number, signal: AbortSignal, reportAdvance?: () => void): Promise<Uint8Array> {
		const start = index * blockFrames;
		const frames = Math.min(blockFrames, source.frameCount - start);
		const channels = await readBlock({ index, start, frames }, signal, resetCache, reportAdvance);
		signal.throwIfAborted();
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
		return bytes;
	}

	function close(): Promise<void> {
		lifetime.abort(new Error('The Tracktion PCM source is closed.'));
		resetCache();
		closing ??= release();
		return closing;
	}
}
