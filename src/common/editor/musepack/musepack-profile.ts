/* SPDX-License-Identifier: AGPL-3.0-only */

export const MUSEPACK_MIME_TYPE = 'audio/x-musepack';
export const MUSEPACK_EXPORT_DESCRIPTOR = {
	id: 'musepack', label: 'Musepack (MPC)', backend: 'ffmpeg', extension: 'mpc', mimeType: MUSEPACK_MIME_TYPE,
	container: 'Musepack SV8', codec: 'musepack', lossless: false, bundled: true, maximumChannels: 2, sampleFormats: [], defaults: {},
} as const;
export const MUSEPACK_PROFILE = Object.freeze({
	sampleRates: Object.freeze([32_000, 37_800, 44_100, 48_000]),
	channelCounts: Object.freeze([1, 2]),
});

export function nearestMusepackSampleRate(rate: number): number {
	return MUSEPACK_PROFILE.sampleRates.reduce((nearest, candidate) =>
		Math.abs(candidate - rate) < Math.abs(nearest - rate) ? candidate : nearest);
}

export function assertMusepackGeometry(sampleRate: number, channelCount: number): void {
	if (!MUSEPACK_PROFILE.sampleRates.includes(sampleRate) || !MUSEPACK_PROFILE.channelCounts.includes(channelCount)) {
		throw new RangeError('Musepack requires mono or stereo at 32, 37.8, 44.1, or 48 kHz.');
	}
}

export function isMusepackHeader(bytes: Uint8Array): boolean {
	return bytes[0] === 0x4d && bytes[1] === 0x50
		&& (bytes[2] === 0x43 && bytes[3] === 0x4b || bytes[2] === 0x2b && (bytes[3]! & 15) === 7);
}
