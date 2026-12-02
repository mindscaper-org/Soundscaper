/* SPDX-License-Identifier: AGPL-3.0-only */

import { AC3_SAMPLE_RATES, ac3EncodeBitrates } from '../src/common/editor/ac3/ac3-syncframes.ts';
import { amrProfile, isAmrFormat } from '../src/common/editor/amr/amr-profile.ts';
import { WMA_EXPORT_BITRATES, WMA_EXPORT_SAMPLE_RATES } from '../src/common/editor/wma/wma-export-profile.ts';
import { maximumDesktopAudioChannelCount } from './desktop-audio-decode-formats.ts';
import type { DesktopAudioCodecFormat } from './desktop-audio-codec-operation-contract.ts';

const COMMON_SAMPLE_RATE_VALUES = Object.freeze([
	8_000, 11_025, 12_000, 16_000, 22_050, 24_000, 32_000, 44_100, 48_000,
	88_200, 96_000, 176_400, 192_000,
]);
const MPEG_AUDIO_SAMPLE_RATE_VALUES = Object.freeze([
	8_000, 11_025, 12_000, 16_000, 22_050, 24_000, 32_000, 44_100, 48_000,
]);
const MP2_SAMPLE_RATE_VALUES = Object.freeze([32_000, 44_100, 48_000]);
const OPUS_SAMPLE_RATE_VALUES = Object.freeze([8_000, 12_000, 16_000, 24_000, 48_000]);
const AAC_SAMPLE_RATE_VALUES = Object.freeze([
	8_000, 11_025, 12_000, 16_000, 22_050, 24_000, 32_000, 44_100, 48_000, 64_000, 88_200, 96_000,
]);
const MP3_BITRATE_VALUES = Object.freeze([32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]);
const OPUS_BITRATE_VALUES = Object.freeze([16, 24, 32, 48, 64, 80, 96, 112, 128, 160, 192, 256]);
const MP2_BITRATE_VALUES = Object.freeze([32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384]);
const AAC_BITRATE_VALUES = Object.freeze([32, 48, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]);
const EMPTY_NUMBER_VALUES = Object.freeze([] as number[]);

export function desktopAudioCodecEncodeSampleRates(
	format: DesktopAudioCodecFormat,
): readonly number[] {
	if (format === 'ac3') return AC3_SAMPLE_RATES;
	if (format === 'wma') return WMA_EXPORT_SAMPLE_RATES;
	if (isAmrFormat(format)) return amrProfile(format).sampleRates;
	if (format === 'opus') return OPUS_SAMPLE_RATE_VALUES;
	if (format === 'mp2') return MP2_SAMPLE_RATE_VALUES;
	if (format === 'mp3') return MPEG_AUDIO_SAMPLE_RATE_VALUES;
	if (format === 'aac-m4a') return AAC_SAMPLE_RATE_VALUES;
	return COMMON_SAMPLE_RATE_VALUES;
}

export function desktopAudioCodecEncodeBitRates(
	format: DesktopAudioCodecFormat,
	sampleRate?: number,
	channelCount?: number,
): readonly number[] {
	if (format === 'ac3') return ac3EncodeBitrates(sampleRate, channelCount);
	if (format === 'wma') return sampleRate === undefined || (WMA_EXPORT_SAMPLE_RATES.includes(sampleRate)
		&& (channelCount === 1 || channelCount === 2)) ? WMA_EXPORT_BITRATES : EMPTY_NUMBER_VALUES;
	if (isAmrFormat(format)) {
		const profile = amrProfile(format);
		return (sampleRate === undefined || sampleRate === profile.sampleRates[0])
			&& (channelCount === undefined || channelCount === 1) ? profile.bitrates : EMPTY_NUMBER_VALUES;
	}
	const values = format === 'mp3' ? MP3_BITRATE_VALUES
		: format === 'opus' ? OPUS_BITRATE_VALUES
			: format === 'mp2' ? MP2_BITRATE_VALUES
				: format === 'aac-m4a' ? AAC_BITRATE_VALUES : EMPTY_NUMBER_VALUES;
	if (sampleRate === undefined) return values;
	if (!desktopAudioCodecEncodeSampleRates(format).includes(sampleRate)) return EMPTY_NUMBER_VALUES;
	if (format === 'mp3') {
		const maximum = sampleRate <= 12_000 ? 64 : sampleRate <= 24_000 ? 160 : 320;
		return Object.freeze(values.filter((bitrate) => bitrate <= maximum));
	}
	if (format === 'aac-m4a') {
		if (!Number.isSafeInteger(channelCount) || Number(channelCount) < 1
			|| Number(channelCount) > maximumDesktopAudioChannelCount(format)) return EMPTY_NUMBER_VALUES;
		return Object.freeze(values.filter((bitrate) => (
			bitrate * 1_000 * 1_024 <= 6_144 * Number(channelCount) * sampleRate
		)));
	}
	return values;
}
