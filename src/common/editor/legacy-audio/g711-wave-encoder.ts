/* SPDX-License-Identifier: AGPL-3.0-only */

import { LARGE_AUDIO_DURATION_SECONDS, LARGE_AUDIO_PCM_CHUNK_FRAMES } from '../large-audio-policy.ts';
import type { LegacyAudioEncoder } from './legacy-audio-codec.ts';
import { validateLegacyAudioExportProfile, type G711WaveFormat } from './legacy-audio-profile.ts';

export function openG711WaveEncoder({ format, frameCount, sampleRate, channelCount, bitrateKbps }: Readonly<{
	format: G711WaveFormat;
	frameCount: number;
	sampleRate: number;
	channelCount: number;
	bitrateKbps: number;
}>): LegacyAudioEncoder {
	validateLegacyAudioExportProfile(format, sampleRate, channelCount, bitrateKbps);
	if (!Number.isSafeInteger(frameCount) || frameCount < 1 || frameCount > sampleRate * LARGE_AUDIO_DURATION_SECONDS) {
		throw new RangeError('The G.711 WAVE encoder accepts up to one hour of PCM.');
	}
	const alaw = format === 'g711-alaw';
	const encode = alaw ? encodeAlaw : encodeMulaw;
	const header = waveHeader(alaw ? 6 : 7, frameCount);
	let written = 0;
	let closed = false;
	return {
		write(pcm, frames) {
			if (closed) throw new Error('The G.711 WAVE encoder is closed.');
			if (!(pcm instanceof Uint8Array) || !Number.isSafeInteger(frames) || frames < 1 || frames > LARGE_AUDIO_PCM_CHUNK_FRAMES
				|| pcm.byteLength !== frames * 4 || frames > frameCount - written) {
				throw new RangeError('The G.711 WAVE encoder PCM block has invalid geometry.');
			}
			const prefix = written === 0 ? header.byteLength : 0;
			const result = new Uint8Array(prefix + frames);
			if (prefix) result.set(header);
			const bytes = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
			for (let index = 0; index < frames; index++) {
				const sample = bytes.getFloat32(index * 4, true);
				if (!Number.isFinite(sample)) throw new RangeError('The export includes non-finite PCM.');
				result[prefix + index] = encode(Math.max(-32768, Math.min(32767, Math.round(sample * 32768))));
			}
			written += frames;
			return result;
		},
		finish() {
			if (closed || written !== frameCount) throw new Error('The G.711 WAVE encoder cannot finish this stream.');
			closed = true;
			return new Uint8Array(frameCount % 2);
		},
		close() { closed = true; },
	};
}

function waveHeader(tag: number, frames: number): Uint8Array<ArrayBuffer> {
	const bytes = new Uint8Array(58);
	const ascii = new TextEncoder();
	const view = new DataView(bytes.buffer);
	bytes.set(ascii.encode('RIFF'), 0);
	view.setUint32(4, bytes.length - 8 + frames + frames % 2, true);
	bytes.set(ascii.encode('WAVEfmt '), 8);
	view.setUint32(16, 18, true);
	view.setUint16(20, tag, true);
	view.setUint16(22, 1, true);
	view.setUint32(24, 8000, true);
	view.setUint32(28, 8000, true);
	view.setUint16(32, 1, true);
	view.setUint16(34, 8, true);
	bytes.set(ascii.encode('fact'), 38);
	view.setUint32(42, 4, true);
	view.setUint32(46, frames, true);
	bytes.set(ascii.encode('data'), 50);
	view.setUint32(54, frames, true);
	return bytes;
}

function encodeAlaw(sample: number): number {
	const signed = sample >> 3;
	const magnitude = signed < 0 ? -signed - 1 : signed;
	const segment = Math.max(0, 27 - Math.clz32(magnitude));
	const quantization = (magnitude >> Math.max(1, segment)) & 15;
	return ((segment << 4) | quantization) ^ (signed < 0 ? 0x55 : 0xd5);
}

function encodeMulaw(sample: number): number {
	const biased = Math.min(32635, Math.abs(sample)) + 132;
	const segment = 24 - Math.clz32(biased);
	const quantization = (biased >> (segment + 3)) & 15;
	return ((segment << 4) | quantization) ^ (sample < 0 ? 0x7f : 0xff);
}
