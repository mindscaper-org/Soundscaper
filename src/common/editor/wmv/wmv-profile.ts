/* SPDX-License-Identifier: AGPL-3.0-only */

export type WmvExportFormat = 'wmv7' | 'wmv8';

export const WMV_MIME_TYPE = 'video/x-ms-wmv';
export const WMV_MAXIMUM_BYTES = 512 * 1024 * 1024;
export const WMV_MAXIMUM_AUDIO_PACKET_FRAMES = 16_384;
export const WMV_MAXIMUM_OUTPUT_PACKET_BYTES = 8 * 1024 * 1024;
export const MAXIMUM_LEGACY_VIDEO_PREFIX_BYTES = 64 * 1024;

export interface WmvGeometry {
	readonly width: number;
	readonly height: number;
	readonly frameRate: Readonly<{ num: number; den: number }>;
}

export interface WmvAudioGeometry {
	readonly sampleRate: number;
	readonly channelCount: number;
}

export function isWmvExportFormat(value: unknown): value is WmvExportFormat {
	return value === 'wmv7' || value === 'wmv8';
}

export function assertWmvGeometry({ width, height, frameRate }: WmvGeometry): void {
	const { num, den } = frameRate;
	if (!Number.isSafeInteger(width) || width < 2 || width > 1280 || width % 2 !== 0
		|| !Number.isSafeInteger(height) || height < 2 || height > 720 || height % 2 !== 0
		|| !Number.isSafeInteger(den) || den < 1 || den > 1_000_000
		|| !Number.isSafeInteger(num) || num < den || num > den * 30) {
		throw new RangeError('WMV export requires even dimensions up to 1280 × 720 and a frame rate of 1–30 fps.');
	}
}

export function assertWmvAudioGeometry({ sampleRate, channelCount }: WmvAudioGeometry): void {
	if ((sampleRate !== 44_100 && sampleRate !== 48_000) || (channelCount !== 1 && channelCount !== 2)) {
		throw new RangeError('WMV audio requires mono or stereo at 44.1 or 48 kHz.');
	}
}

export function wmvVideoBitrate(geometry: WmvGeometry, quality: 'draft' | 'balanced' | 'high'): number {
	const { width, height, frameRate } = geometry;
	const tier = { draft: 0.08, balanced: 0.14, high: 0.22 }[quality];
	return Math.min(8_000_000, Math.max(64_000, Math.round(width * height * frameRate.num / frameRate.den * tier)));
}
