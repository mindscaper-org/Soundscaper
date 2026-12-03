/* SPDX-License-Identifier: AGPL-3.0-only */
import { LARGE_AUDIO_PCM_CHUNK_FRAMES } from '../large-audio-policy.ts';

interface Decoder {
	readonly sampleRate: number;
	readonly channelCount: number;
	read(): Float32Array<ArrayBuffer> | null;
	close(): void;
}

/** Count the PCM extent before publishing it. Rewind large assets instead of retaining their PCM. */
export async function prepareLegacyAudioImportDecoder(open: () => Promise<Decoder>): Promise<Decoder & { readonly frameCount: number }> {
	const probe = await open();
	const { sampleRate, channelCount } = probe;
	const output = batchDecoder(probe);
	const cache: (Float32Array<ArrayBuffer> | undefined)[] = [];
	const cacheLimit = 32 * 1024 * 1024;
	let byteLength = 0;
	try {
		for (let packet = output.read(); packet; packet = output.read()) {
			byteLength += packet.byteLength;
			if (byteLength <= cacheLimit) cache.push(packet);
			else cache.length = 0;
		}
	} finally { output.close(); }
	if (byteLength === 0) throw new RangeError('The audio stream has no decoded samples.');
	const frameCount = byteLength / (channelCount * Float32Array.BYTES_PER_ELEMENT);
	if (byteLength > cacheLimit) {
		const decoder = await open();
		if (decoder.sampleRate !== sampleRate || decoder.channelCount !== channelCount) {
			decoder.close();
			throw new RangeError('The reopened audio stream has different PCM geometry.');
		}
		return { ...batchDecoder(decoder), frameCount };
	}
	let cursor = 0;
	return {
		sampleRate, channelCount, frameCount,
		read() {
			if (cursor >= cache.length) return null;
			const packet = cache[cursor]!;
			cache[cursor++] = undefined;
			return packet;
		},
		close() { cache.length = 0; },
	};
}

function batchDecoder(decoder: Decoder): Decoder {
	const valuesPerPacket = LARGE_AUDIO_PCM_CHUNK_FRAMES * decoder.channelCount;
	let remaining: Float32Array<ArrayBuffer> | null = null;
	let offset = 0, ended = false;
	return {
		sampleRate: decoder.sampleRate, channelCount: decoder.channelCount,
		read() {
			if (ended) return null;
			const output = new Float32Array(valuesPerPacket);
			let size = 0;
			while (size < valuesPerPacket) {
				if (remaining === null || offset === remaining.length) {
					remaining = decoder.read();
					offset = 0;
					if (!remaining) { ended = true; break; }
					if (remaining.length === 0 || remaining.length % decoder.channelCount !== 0) throw new RangeError('The decoder returned invalid PCM.');
				}
				const count = Math.min(remaining.length - offset, valuesPerPacket - size);
				output.set(remaining.subarray(offset, offset + count), size);
				size += count;
				offset += count;
			}
			return size === 0 ? null : size === output.length ? output : output.slice(0, size);
		},
		close() { ended = true; remaining = null; decoder.close(); },
	};
}
