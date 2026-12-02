/* SPDX-License-Identifier: AGPL-3.0-only */

export const HE_AAC_SAMPLE_RATES: readonly number[] = Object.freeze([32_000, 44_100, 48_000]);
export const HE_AAC_BITRATES: readonly number[] = Object.freeze([32, 48, 64]);
export const HE_AAC_DEFAULT_BITRATE = 48;
// The pinned FDK encoder's full delay with dual-rate SBR, in output samples.
export const HE_AAC_ENCODER_DELAY = 5_058;
export const HE_AAC_PACKET_FRAMES = 2_048;

// Sampling frequency indices used in MPEG-4 AAC and ADTS.
export const AAC_RATES = [96_000, 88_200, 64_000, 48_000, 44_100, 32_000, 24_000, 22_050, 16_000, 12_000, 11_025, 8_000] as const;
export const AAC_LC_SAMPLE_RATES: readonly number[] = Object.freeze([...AAC_RATES].reverse());
const AAC_LC_BITRATES = Object.freeze([32, 48, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]);
const NO_BITRATES: readonly number[] = Object.freeze([]);

export function aacLcEncodeBitrates(sampleRate?: number, channelCount?: number): readonly number[] {
	if (sampleRate === undefined) return AAC_LC_BITRATES;
	if (!AAC_LC_SAMPLE_RATES.includes(sampleRate) || channelCount === undefined
		|| !Number.isSafeInteger(channelCount) || channelCount < 1 || channelCount > 8) return NO_BITRATES;
	return Object.freeze(AAC_LC_BITRATES.filter(bitrate => bitrate * 1_000 * 1_024 <= 6_144 * channelCount * sampleRate));
}

export function heAacEncodeBitrates(sampleRate?: number, channelCount?: number): readonly number[] {
	return sampleRate === undefined || (HE_AAC_SAMPLE_RATES.includes(sampleRate)
		&& (channelCount === 1 || channelCount === 2)) ? HE_AAC_BITRATES : NO_BITRATES;
}

/** Backward-compatible SBR signaling with an explicit PS=0 for mono playback. */
export function heAacAudioSpecificConfig(sampleRate: number, channels: number): Uint8Array<ArrayBuffer> {
	const core = AAC_RATES.findIndex(rate => rate === sampleRate / 2);
	const extension = AAC_RATES.findIndex(rate => rate === sampleRate);
	return Uint8Array.of(2 << 3 | core >> 1, (core & 1) << 7 | channels << 3,
		0x56, 0xe5, 0x85 | extension << 3, 0x48, 0);
}

export function exactHeAacAudioSpecificConfig(data: ArrayBufferLike | ArrayBufferView | undefined,
	sampleRate: number, channels: number): boolean {
	if (!data || (channels !== 1 && channels !== 2)) return false;
	const description = ArrayBuffer.isView(data)
		? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
	const core = AAC_RATES.findIndex(rate => rate === sampleRate / 2);
	const extension = AAC_RATES.findIndex(rate => rate === sampleRate);
	if (core < 0 || extension < 0) return false;
	if (description.length === 4) {
		const hierarchical = Uint8Array.of(5 << 3 | core >> 1, (core & 1) << 7 | channels << 3 | extension >> 1,
			(extension & 1) << 7 | 2 << 2, 0);
		return hierarchical.every((byte, index) => byte === description[index]);
	}
	const sync = heAacAudioSpecificConfig(sampleRate, channels);
	if (description.length === 5) sync[4] = sync[4]! & ~0x07;
	return (description.length === 5 || description.length === 7)
		&& description.every((byte, index) => byte === sync[index]);
}
