/* SPDX-License-Identifier: AGPL-3.0-only */

export const AC3_FRAME_SAMPLES = 1_536;
export const AC3_ENCODER_DELAY = 256;
export const AC3_MAX_FRAME_BYTES = 3_840;
export const AC3_SAMPLE_RATES = Object.freeze([48_000, 44_100, 32_000]);
const BITRATES = [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 448, 512, 576, 640];
const CHANNELS = [2, 1, 2, 3, 3, 4, 4, 5];

export interface Ac3Syncframe {
	readonly byteLength: number;
	readonly sampleRate: number;
	readonly bitrateKbps: number;
	readonly channelCount: number;
	readonly audioCodingMode: number;
	readonly lfe: boolean;
}

export function ac3EncodeBitrate(channelCount: number): number | undefined {
	return channelCount === 1 ? 96 : channelCount === 2 ? 192 : channelCount === 6 ? 448 : undefined;
}

export function ac3EncodeBitrates(sampleRate?: number, channelCount?: number): readonly number[] {
	if (sampleRate !== undefined && !AC3_SAMPLE_RATES.includes(sampleRate)) return Object.freeze([]);
	if (channelCount === undefined) return Object.freeze([96, 192, 448]);
	const bitrate = ac3EncodeBitrate(channelCount);
	return Object.freeze(bitrate === undefined ? [] : [bitrate]);
}

/** Read the A/52 baseline header. A caller reading a prefix checks the body extent separately. */
export function readAc3Syncframe(bytes: Uint8Array, offset = 0): Ac3Syncframe | null {
	if (offset < 0 || bytes.length - offset < 7 || bytes[offset] !== 0x0b || bytes[offset + 1] !== 0x77
		|| bytes[offset + 5]! >>> 3 !== 8) return null;
	const rateCode = bytes[offset + 4]! >>> 6;
	const sampleRate = AC3_SAMPLE_RATES[rateCode];
	const sizeCode = bytes[offset + 4]! & 63;
	const bitrateKbps = BITRATES[sizeCode >>> 1];
	if (!sampleRate || !bitrateKbps) return null;
	const modeByte = bytes[offset + 6]!;
	const audioCodingMode = modeByte >>> 5;
	let lfeBit = 4;
	if (audioCodingMode & 1 && audioCodingMode !== 1) lfeBit -= 2;
	if (audioCodingMode & 4) lfeBit -= 2;
	if (audioCodingMode === 2) lfeBit -= 2;
	const lfe = Boolean(modeByte & (1 << lfeBit));
	const byteLength = rateCode === 0 ? bitrateKbps * 4 : rateCode === 2 ? bitrateKbps * 6
		: 2 * (Math.floor(bitrateKbps * 320 / 147) + (sizeCode & 1));
	return { byteLength, sampleRate, bitrateKbps, channelCount: CHANNELS[audioCodingMode]! + Number(lfe), audioCodingMode, lfe };
}

export function inspectAc3Stream(bytes: Uint8Array, expected?: Readonly<{
	readonly sampleRate: number;
	readonly channelCount: number;
	readonly bitrateKbps: number;
}>): Ac3Syncframe & { readonly frameCount: number } {
	const first = readAc3Syncframe(bytes);
	if (!first) throw new RangeError('Expected a baseline AC-3 stream.');
	let frames = 0;
	for (let offset = 0; offset < bytes.length;) {
		const frame = readAc3Syncframe(bytes, offset);
		if (!frame || frame.byteLength > bytes.length - offset || frame.sampleRate !== first.sampleRate
			|| frame.audioCodingMode !== first.audioCodingMode || frame.lfe !== first.lfe
			|| (expected && (frame.sampleRate !== expected.sampleRate || frame.channelCount !== expected.channelCount
				|| frame.bitrateKbps !== expected.bitrateKbps))) {
			throw new RangeError('Invalid or inconsistent AC-3 syncframes.');
		}
		offset += frame.byteLength;
		frames++;
	}
	return { ...first, frameCount: frames * AC3_FRAME_SAMPLES };
}
