/* SPDX-License-Identifier: AGPL-3.0-only */
import { LARGE_AUDIO_DURATION_SECONDS, LARGE_AUDIO_PCM_CHUNK_FRAMES } from '../large-audio-policy.ts';

interface Decoder {
	readonly sampleRate: number;
	readonly channelCount: number;
	/** One interleaved Float32 block, with ownership for the caller. */
	read(): Float32Array<ArrayBuffer> | null;
	close(): void;
}

const PCM_CACHE_BYTES = 32 * 1024 * 1024;

/** Count exact PCM before publication. Pack no discarded blocks, and replay oversized streams. */
export async function prepareMeasuredPcmDecoder(open: () => Promise<Decoder>): Promise<Decoder & { readonly frameCount: number }> {
	const probe = await open();
	const { sampleRate, channelCount } = probe;
	const output = batchDecoder(probe);
	const cache: (Float32Array<ArrayBuffer> | undefined)[] = [];
	const bytesPerFrame = channelCount * Float32Array.BYTES_PER_ELEMENT;
	const maximumBytes = sampleRate * LARGE_AUDIO_DURATION_SECONDS * bytesPerFrame;
	let byteLength = 0;
	try {
		if (!Number.isSafeInteger(sampleRate) || sampleRate < 8000 || sampleRate > 192_000
			|| !Number.isSafeInteger(channelCount) || channelCount < 1 || channelCount > 8) throw invalidGeometry();
		for (let packet = output.read(); packet; packet = output.read()) {
			byteLength += packet.byteLength;
			if (byteLength > maximumBytes) throw invalidExtent();
			if (byteLength > PCM_CACHE_BYTES) {
				cache.length = 0;
				byteLength += output.measureRemaining(maximumBytes - byteLength);
				break;
			}
			cache.push(packet);
		}
	} finally { output.close(); }
	if (byteLength === 0) throw new RangeError('The audio stream has no decoded samples.');
	const frameCount = byteLength / bytesPerFrame;
	if (byteLength > PCM_CACHE_BYTES) return preparePcmReplay(await open(), { sampleRate, channelCount, frameCount });
	let cursor = 0, closed = false;
	return {
		sampleRate, channelCount, frameCount,
		read() {
			if (closed) throw new Error('The audio decoder is closed.');
			if (cursor >= cache.length) return null;
			const packet = cache[cursor]!;
			cache[cursor++] = undefined;
			return packet;
		},
		close() { closed = true; cache.length = 0; },
	};
}

function preparePcmReplay(decoder: Decoder, expected: Readonly<{ sampleRate: number; channelCount: number; frameCount: number }>) {
	if (decoder.sampleRate !== expected.sampleRate || decoder.channelCount !== expected.channelCount) {
		decoder.close();
		throw new RangeError('The reopened audio stream has different PCM geometry.');
	}
	const batched = batchDecoder(decoder);
	let samples = expected.channelCount * expected.frameCount;
	return {
		...expected,
		read() {
			const packet = batched.read();
			if (!packet && samples !== 0 || packet && packet.length > samples) throw invalidExtent();
			samples -= packet?.length ?? 0;
			return packet;
		},
		close: batched.close,
	};
}

function batchDecoder(decoder: Decoder): Decoder & { measureRemaining(maximumBytes: number): number } {
	const valuesPerPacket = LARGE_AUDIO_PCM_CHUNK_FRAMES * decoder.channelCount;
	let remaining: Float32Array<ArrayBuffer> | null = null;
	let offset = 0, ended = false, closed = false;
	const next = (): void => {
		remaining = decoder.read();
		offset = 0;
		if (!remaining) { ended = true; return; }
		if (remaining.length === 0 || remaining.length % decoder.channelCount !== 0) throw invalidGeometry();
	};
	return {
		sampleRate: decoder.sampleRate, channelCount: decoder.channelCount,
		read() {
			if (closed) throw new Error('The audio decoder is closed.');
			if (ended) return null;
			if (remaining === null || offset === remaining.length) next();
			if (!remaining) return null;
			if (offset === 0 && remaining.length === valuesPerPacket
				&& remaining.byteOffset === 0 && remaining.byteLength === remaining.buffer.byteLength) {
				const owned = remaining;
				remaining = null;
				return owned;
			}
			const output = new Float32Array(valuesPerPacket);
			let size = 0;
			while (remaining && size < valuesPerPacket) {
				const count = Math.min(remaining.length - offset, valuesPerPacket - size);
				output.set(remaining.subarray(offset, offset + count), size);
				size += count;
				offset += count;
				if (offset === remaining.length && size < valuesPerPacket) next();
			}
			return size === output.length ? output : output.slice(0, size);
		},
		measureRemaining(maximumBytes) {
			let bytes = 0;
			if (!remaining && !ended) next();
			while (remaining) {
				bytes += (remaining.length - offset) * Float32Array.BYTES_PER_ELEMENT;
				if (bytes > maximumBytes) throw invalidExtent();
				next();
			}
			return bytes;
		},
		close() {
			if (closed) return;
			closed = true;
			remaining = null;
			decoder.close();
		},
	};
}

function invalidGeometry(): RangeError { return new RangeError('The decoder returned invalid PCM geometry.'); }
function invalidExtent(): RangeError { return new RangeError('The measured PCM extent is invalid or exceeds one hour.'); }
