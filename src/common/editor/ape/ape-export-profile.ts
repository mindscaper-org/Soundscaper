/* SPDX-License-Identifier: AGPL-3.0-only */

export const APE_FRAME_SAMPLES = 73_728;
export const APE_MAXIMUM_OUTPUT_PACKET_BYTES = 3 * 1024 * 1024;
export const APE_EXPORT_PROFILE = Object.freeze({
	sampleRates: Object.freeze([8_000, 11_025, 12_000, 16_000, 22_050, 24_000, 32_000, 44_100, 48_000,
		64_000, 88_200, 96_000, 128_000, 176_400, 192_000]),
	channelCounts: Object.freeze([1, 2]),
	bitrateKbps: () => [0],
});

export function validateApeExportGeometry(sampleRate: number, channelCount: number): void {
	if (!APE_EXPORT_PROFILE.sampleRates.includes(sampleRate) || !APE_EXPORT_PROFILE.channelCounts.includes(channelCount)) {
		throw new RangeError('Unsupported settings for the Monkey’s Audio encoder.');
	}
}
