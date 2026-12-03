/* SPDX-License-Identifier: AGPL-3.0-only */

import type { WmvAudioGeometry, WmvGeometry } from './wmv-profile.ts';

function entry<
	Id extends string, Container extends string, Extension extends string, Mime extends string, Codec extends string,
	Audio extends 'mp2' | 'aac' | 'pcm_s16le' | null, Pixel extends 'yuv420p' | 'yuvj420p',
>(id: Id, code: number, container: Container, extension: Extension, mimeType: Mime, videoCodec: Codec,
	audioCodec: Audio, pixelFormat: Pixel, label: string) {
	return Object.freeze({
		id, code, label, extension, mimeType, container, videoCodec, audioCodec, pixelFormat,
		videoEncoder: videoCodec === 'flv1' ? 'flv' : videoCodec, audioEncoder: audioCodec,
		subtitleCodec: null, productIds: Object.freeze(['framescaper']), bundled: true,
		requiredEncoders: Object.freeze(audioCodec ? [videoCodec === 'flv1' ? 'flv' : videoCodec, audioCodec] : [videoCodec]),
		requiredMuxers: Object.freeze([container]),
	});
}

export const LEGACY_VIDEO_DELIVERIES = Object.freeze({
	h261: entry('h261', 11, 'h261', 'h261', 'video/h261', 'h261', null, 'yuv420p', 'H.261 (CIF, picture only)'),
	h263: entry('h263', 12, 'h263', 'h263', 'video/h263', 'h263', null, 'yuv420p', 'H.263 (CIF, picture only)'),
	h263plus: entry('h263plus', 13, 'h263', 'h263', 'video/h263', 'h263p', null, 'yuv420p', 'H.263+ (picture only)'),
	flv1: entry('flv1', 14, 'flv', 'flv', 'video/x-flv', 'flv1', 'aac', 'yuv420p', 'Sorenson Spark (FLV)'),
	mpeg1: entry('mpeg1', 15, 'mpeg', 'mpg', 'video/mpeg', 'mpeg1video', 'mp2', 'yuv420p', 'MPEG-1 program stream'),
	'mpeg2-program': entry('mpeg2-program', 16, 'vob', 'mpg', 'video/mpeg', 'mpeg2video', 'mp2', 'yuv420p', 'MPEG-2 program stream'),
	'mjpeg-avi': entry('mjpeg-avi', 17, 'avi', 'avi', 'video/x-msvideo', 'mjpeg', 'pcm_s16le', 'yuvj420p', 'Motion JPEG (AVI)'),
	dv: entry('dv', 18, 'dv', 'dv', 'video/dv', 'dvvideo', 'pcm_s16le', 'yuv420p', 'DV PAL (720 × 576, 25 fps)'),
	jpeg2000: entry('jpeg2000', 19, 'mov', 'mov', 'video/quicktime', 'jpeg2000', 'pcm_s16le', 'yuv420p', 'Motion JPEG 2000 (MOV)'),
	rv10: entry('rv10', 20, 'rm', 'rm', 'application/vnd.rn-realmedia', 'rv10', null, 'yuv420p', 'RealVideo 1.0 (picture only)'),
	rv20: entry('rv20', 21, 'rm', 'rm', 'application/vnd.rn-realmedia', 'rv20', null, 'yuv420p', 'RealVideo G2 (picture only)'),
	'mpeg4-visual': entry('mpeg4-visual', 22, 'mp4', 'mp4', 'video/mp4', 'mpeg4', 'aac', 'yuv420p', 'MPEG-4 Part 2 Visual (MP4)'),
});

export type LegacyVideoDelivery = keyof typeof LEGACY_VIDEO_DELIVERIES;
export const PAL_DV_BYTES_PER_PICTURE = 144_000;
export const PAL_DV_AUDIO_FRAMES_PER_PICTURE = 1_920;
export const LEGACY_VIDEO_MAXIMUM_FRAME_RATE = 60;

export function isLegacyVideoDelivery(value: unknown): value is LegacyVideoDelivery {
	return typeof value === 'string' && Object.hasOwn(LEGACY_VIDEO_DELIVERIES, value);
}

const CIF_CANVAS = Object.freeze({ width: 352, height: 288, frameRate: Object.freeze({ num: 30_000, den: 1001 }) });
const DV_CANVAS = Object.freeze({ width: 720, height: 576, frameRate: Object.freeze({ num: 25, den: 1 }) });

export function legacyVideoFixedCanvas(format: unknown): WmvGeometry | undefined {
	if (format === 'h261' || format === 'h263') return CIF_CANVAS;
	if (format === 'dv') return DV_CANVAS;
	return undefined;
}

export function assertLegacyVideoDeliveryGeometry(format: LegacyVideoDelivery, { width, height, frameRate }: WmvGeometry): void {
	const { num, den } = frameRate;
	const maximumWidth = format === 'mpeg2-program' ? 1920 : 1280;
	const maximumHeight = format === 'mpeg2-program' ? 1080 : 720;
	if (!Number.isSafeInteger(width) || width < 2 || width > maximumWidth || width % 2 !== 0
		|| !Number.isSafeInteger(height) || height < 2 || height > maximumHeight || height % 2 !== 0
		|| !Number.isSafeInteger(den) || den < 1 || den > 1_000_000
		|| !Number.isSafeInteger(num) || num < den || num > den * LEGACY_VIDEO_MAXIMUM_FRAME_RATE) {
		throw new RangeError(`The selected legacy video format requires even dimensions up to ${maximumWidth} × ${maximumHeight} and 1–${LEGACY_VIDEO_MAXIMUM_FRAME_RATE} fps.`);
	}
	if ((format === 'h261' || format === 'h263') && (width !== 352 || height !== 288 || num * 1001 !== den * 30000)) {
		throw new RangeError('H.261 and baseline H.263 require a 352 × 288 raster at 30000/1001 fps.');
	}
	if ((format === 'h263plus' || format === 'rv20') && (width % 4 !== 0 || height % 4 !== 0)) {
		throw new RangeError('H.263+ and RealVideo G2 require dimensions divisible by four.');
	}
	if (format === 'rv10' && (width % 16 !== 0 || height % 16 !== 0)) {
		throw new RangeError('RealVideo 1.0 requires dimensions divisible by 16.');
	}
	if (format === 'h263plus' && ![1000, 1001].some(base => {
		const divisor = (1_800_000 * den) / (base * num);
		return Number.isInteger(divisor) && divisor >= 1 && divisor <= 127;
	})) {
		throw new RangeError('H.263+ requires a frame rate represented exactly by its picture clock.');
	}
	if (format === 'dv' && (width !== 720 || height !== 576 || num !== 25 * den)) {
		throw new RangeError('PAL DV export requires a 720 × 576 raster at 25 fps.');
	}
	if ((format === 'mpeg1' || format === 'mpeg2-program')
		&& ![24, 25, 30, 50, 60].some(rate => num === rate * den)
		&& ![24_000, 30_000, 60_000].some(rate => num * 1001 === rate * den)) {
		throw new RangeError('MPEG-1/2 export requires one of the standard frame rates from 24 to 60 fps.');
	}
}

export function assertLegacyVideoDeliveryAudio(format: LegacyVideoDelivery, audio: WmvAudioGeometry): void {
	if (LEGACY_VIDEO_DELIVERIES[format].audioCodec === null) {
		throw new RangeError('The selected legacy video format requires picture-only export.');
	}
	if (format === 'dv' && (audio.sampleRate !== 48000 || audio.channelCount !== 2)) {
		throw new RangeError('PAL DV audio requires 48 kHz stereo.');
	}
}
