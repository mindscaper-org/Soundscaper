/* SPDX-License-Identifier: AGPL-3.0-only */

import { WMV_MIME_TYPE, type WmvExportFormat } from './wmv/wmv-profile.ts';
import { LEGACY_VIDEO_DELIVERIES } from './wmv/legacy-video-delivery.ts';

function wmvFormat<Id extends WmvExportFormat, Codec extends 'wmv1' | 'wmv2'>(id: Id, videoCodec: Codec, label: string) {
	return Object.freeze({
		id, label, extension: 'wmv' as const, mimeType: WMV_MIME_TYPE, container: 'asf' as const,
		productIds: Object.freeze(['framescaper']), bundled: true,
		videoCodec, videoEncoder: videoCodec, audioCodec: 'wmav2' as const, audioEncoder: 'wmav2' as const,
		subtitleCodec: null, pixelFormat: 'yuv420p' as const,
		requiredEncoders: Object.freeze([videoCodec, 'wmav2']), requiredMuxers: Object.freeze(['asf']),
	});
}
export const VIDEO_EXPORT_FORMATS = Object.freeze({
	...LEGACY_VIDEO_DELIVERIES,
	wmv7: wmvFormat('wmv7', 'wmv1', 'WMV 7'),
	wmv8: wmvFormat('wmv8', 'wmv2', 'WMV 8'),
	mp4: Object.freeze({
		id: 'mp4',
		label: 'MP4',
		extension: 'mp4',
		mimeType: 'video/mp4',
		container: 'mp4',
		videoCodec: 'h264',
		videoEncoder: 'libx264',
		audioCodec: 'aac',
		audioEncoder: 'aac',
		// 3GPP timed text is what an MP4 carries captions as; a container with no
		// caption codec states null here and delivers a sidecar instead.
		subtitleCodec: 'mov_text',
		pixelFormat: 'yuv420p',
		requiredEncoders: Object.freeze(['libx264', 'aac']),
		requiredMuxers: Object.freeze(['mp4']),
	}),
	mov: Object.freeze({
		id: 'mov',
		label: 'MOV',
		desktopOnly: true,
		productIds: Object.freeze(['soundscaper']),
		extension: 'mov',
		mimeType: 'video/quicktime',
		container: 'mov',
		videoCodec: 'h264',
		videoEncoder: 'libx264',
		audioCodec: 'aac',
		audioEncoder: 'aac',
		subtitleCodec: 'mov_text',
		pixelFormat: 'yuv420p',
		requiredEncoders: Object.freeze(['libx264', 'aac']),
		requiredMuxers: Object.freeze(['mov']),
	}),
	cineform: Object.freeze({
		id: 'cineform', label: 'CineForm (MOV)', desktopOnly: true, productIds: Object.freeze(['framescaper']),
		extension: 'mov', mimeType: 'video/quicktime', container: 'mov',
		videoCodec: 'cfhd', videoEncoder: 'cfhd', audioCodec: 'pcm_s24le', audioEncoder: 'pcm_s24le',
		subtitleCodec: null, pixelFormat: 'yuv422p10le',
		requiredEncoders: Object.freeze(['cfhd', 'pcm_s24le']), requiredMuxers: Object.freeze(['mov']),
	}),
	webm: Object.freeze({
		id: 'webm',
		label: 'WebM',
		extension: 'webm',
		mimeType: 'video/webm',
		container: 'webm',
		videoCodec: 'vp9',
		videoEncoder: 'libvpx-vp9',
		audioCodec: 'opus',
		audioEncoder: 'libopus',
		subtitleCodec: 'webvtt',
		pixelFormat: 'yuv420p',
		requiredEncoders: Object.freeze(['libvpx-vp9', 'libopus']),
		requiredMuxers: Object.freeze(['webm']),
	}),
});

export type VideoExportFormatId = keyof typeof VIDEO_EXPORT_FORMATS;
export type VideoExportExtension = (typeof VIDEO_EXPORT_FORMATS)[VideoExportFormatId]['extension'];
export type VideoExportMimeType = (typeof VIDEO_EXPORT_FORMATS)[VideoExportFormatId]['mimeType'];

export function isVideoExportFormatId(value: unknown): value is VideoExportFormatId {
	return typeof value === 'string' && Object.hasOwn(VIDEO_EXPORT_FORMATS, value);
}

export function canonicalVideoExportFormat(format: unknown) {
	const value = String(format || 'mp4').trim().toLowerCase();
	if (value === 'h264' || value === 'mpeg4') return 'mp4';
	if (value === 'vp9') return 'webm';
	return value;
}

export function getVideoExportFormat(format: unknown = 'mp4') {
	const id = canonicalVideoExportFormat(format);
	const descriptor = isVideoExportFormatId(id) ? VIDEO_EXPORT_FORMATS[id] : undefined;
	if (!descriptor) throw new RangeError(`Unsupported video export format: ${format}.`);
	return descriptor;
}
