/* SPDX-License-Identifier: AGPL-3.0-only */

export const WMA_EXPORT_SAMPLE_RATES = Object.freeze([44_100, 48_000]);
export const WMA_EXPORT_BITRATES = Object.freeze([64, 96, 128, 160, 192]);
export const WMA_DEFAULT_BITRATE = 128;
export const WMA_MIME_TYPE = 'audio/x-ms-wma';

export function validateWmaExportProfile(sampleRate: number, channelCount: number, bitrateKbps: number): void {
	if (!WMA_EXPORT_SAMPLE_RATES.includes(sampleRate) || (channelCount !== 1 && channelCount !== 2)
		|| !WMA_EXPORT_BITRATES.includes(bitrateKbps)) {
		throw new RangeError('WMA Standard requires mono or stereo, 44.1 or 48 kHz, and a supported constant bit rate.');
	}
}
