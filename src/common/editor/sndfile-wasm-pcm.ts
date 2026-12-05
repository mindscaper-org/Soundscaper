/* SPDX-License-Identifier: AGPL-3.0-only */

import { AUDIO_EDITOR_PCM_CHUNK_FRAMES } from './pcm-chunks.js';
import { inspectWavAdpcmSourceGeometryFromRanges, wavAdpcmDecodedGeometryMatches } from './wav-adpcm-source-geometry.ts';

const SOURCE_PAGE_BYTES = 1024 * 1024;
const MAXIMUM_CHANNELS = 32;
const AUDIO_PACKET_FRAMES = AUDIO_EDITOR_PCM_CHUNK_FRAMES;

export interface SndfileWasmModule {
	readonly HEAPF32: Float32Array;
	_scsnd_open(bytes: number): number;
	_scsnd_close(): void;
	_scsnd_rate(): number;
	_scsnd_channels(): number;
	_scsnd_frames(): number;
	_scsnd_samples(): number;
	_scsnd_read(frames: number): number;
}

export type SndfileWasmFactory = (options: Readonly<{
	readSource(destination: Uint8Array, offset: number): number;
}>) => Promise<SndfileWasmModule>;

export interface SndfileWasmPcmSession {
	readonly geometry: Readonly<{ sampleRate: number; channelCount: number; frameCount: number }>;
	read(chunkFrames?: number): Float32Array<ArrayBuffer>[] | null;
	close(): void;
}

export class UnsupportedSndfilePcmError extends Error {
	constructor() { super('libsndfile could not decode this audio source.'); this.name = 'UnsupportedSndfilePcmError'; }
}

/** Bind a WASM instance to one worker and allow sequential, bounded file sessions. */
export async function createSndfileWasmPcmDecoder(createModule: SndfileWasmFactory,
	readBlob: (blob: Blob) => ArrayBuffer,
) {
	let source: Blob | null = null;
	let page = new Uint8Array(0);
	let pageStart = -1;
	const module = await createModule({ readSource(destination, offset) {
		if (!source || !Number.isSafeInteger(offset) || offset < 0 || offset > source.size) {
			throw new RangeError('libsndfile requested an invalid source range.');
		}
		const end = Math.min(offset + destination.byteLength, source.size);
		let written = 0;
		for (let cursor = offset; cursor < end;) {
			if (cursor < pageStart || cursor >= pageStart + page.byteLength) {
				pageStart = Math.floor(cursor / SOURCE_PAGE_BYTES) * SOURCE_PAGE_BYTES;
				const pageEnd = Math.min(pageStart + SOURCE_PAGE_BYTES, source.size);
				page = new Uint8Array(readBlob(source.slice(pageStart, pageEnd)));
				if (page.byteLength !== pageEnd - pageStart) throw new Error('The PCM source range is incomplete.');
				if (pageStart === 0) normalizeBw64Signature(page);
			}
			const count = Math.min(end - cursor, pageStart + page.byteLength - cursor);
			destination.set(page.subarray(cursor - pageStart, cursor - pageStart + count), written);
			written += count;
			cursor += count;
		}
		return written;
	} });

	return Object.freeze({
		open(file: Blob): SndfileWasmPcmSession {
			if (source) throw new Error('A libsndfile source is already open.');
			source = file;
			let closed = false;
			const close = () => {
				if (closed) return;
				closed = true;
				try { module._scsnd_close(); }
				finally { source = null; page = new Uint8Array(0); pageStart = -1; }
			};
			try {
				if (module._scsnd_open(file.size) !== 1) throw new UnsupportedSndfilePcmError();
				const sampleRate = module._scsnd_rate();
				const channelCount = module._scsnd_channels();
				const decodedFrames = module._scsnd_frames();
				if (!Number.isSafeInteger(decodedFrames) || decodedFrames < 1 || channelCount < 1 || channelCount > MAXIMUM_CHANNELS
					|| sampleRate < 1) throw new Error('libsndfile returned invalid PCM geometry.');
				const adpcm = inspectWavAdpcmSourceGeometryFromRanges(file.size, (start, end) => {
					const bytes = new Uint8Array(readBlob(file.slice(start, end)));
					if (bytes.byteLength !== end - start) throw new Error('The PCM source range is incomplete.');
					return bytes;
				});
				if (adpcm && !wavAdpcmDecodedGeometryMatches(adpcm, sampleRate, channelCount, decodedFrames)) {
					throw new RangeError('libsndfile returned different MS ADPCM source geometry.');
				}
				const frameCount = adpcm?.frameCount ?? decodedFrames;
				let position = 0;
				return Object.freeze({ geometry: Object.freeze({ sampleRate, channelCount, frameCount }), close,
					read(chunkFrames = AUDIO_PACKET_FRAMES) {
						if (!Number.isSafeInteger(chunkFrames) || chunkFrames < 1 || chunkFrames > AUDIO_PACKET_FRAMES) {
							throw new RangeError('The PCM packet frame count is outside its bound.');
						}
						if (closed) throw new Error('The libsndfile session is closed.');
						const frames = Math.min(chunkFrames, frameCount - position);
						if (frames === 0) return null;
						if (module._scsnd_read(frames) !== frames) throw new Error('libsndfile returned an incomplete PCM packet.');
						const heap = module.HEAPF32;
						const start = module._scsnd_samples() / Float32Array.BYTES_PER_ELEMENT;
						if (!Number.isSafeInteger(start) || start < 0 || start + frames * channelCount > heap.length) {
							throw new Error('libsndfile returned an invalid PCM buffer.');
						}
						const channels = Array.from({ length: channelCount }, (_, channel) => {
							const plane = new Float32Array(frames);
							for (let frame = 0; frame < frames; frame++) plane[frame] = heap[start + frame * channelCount + channel]!;
							return plane;
						});
						position += frames;
						return channels;
					},
				});
			} catch (error) { close(); throw error; }
		},
	});
}

function normalizeBw64Signature(bytes: Uint8Array): void {
	if (bytes.byteLength < 12) return;
	const header = new DataView(bytes.buffer, bytes.byteOffset, 12);
	// libsndfile 1.2.2 recognizes RF64, which uses the same ds64 structure.
	if (header.getUint32(0) === 0x42573634 && header.getUint32(8) === 0x57415645) header.setUint32(0, 0x52463634);
}
