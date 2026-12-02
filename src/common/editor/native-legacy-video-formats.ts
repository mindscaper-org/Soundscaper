/* SPDX-License-Identifier: AGPL-3.0-only */

const CIF = Object.freeze({ width: 352, height: 288, frameRate: Object.freeze({ num: 30_000, den: 1_001 }) });
const MPEG2_HD = Object.freeze({ width: 1_920, height: 1_080, frameRate: Object.freeze({ num: 25, den: 1 }) });

const entry = <
	Id extends string, Profile extends string, Container extends string, Extension extends string,
	MimeType extends string, Codec extends string, Encoder extends string, Audio extends 'aac' | 'mp2' | null,
>(
	id: Id, profile: Profile, container: Container, extension: Extension, mimeType: MimeType,
	videoCodec: Codec, encoder: Encoder, audioEncoder: Audio,
	geometry: Readonly<{ width: number; height: number; frameRate: Readonly<{ num: number; den: number }> }> | null,
) => Object.freeze({
	id, profile, format: Object.freeze({ container, extension, mimeType }), videoCodec, encoder, audioEncoder, geometry,
});

export const NATIVE_LEGACY_VIDEO_FORMATS = Object.freeze([
	entry('h261', 'encode-h261', 'h261', 'h261', 'video/h261', 'h261', 'h261', null, CIF),
	entry('h263', 'encode-h263', 'h263', 'h263', 'video/h263', 'h263', 'h263', null, CIF),
	entry('h264', 'encode-h264', 'h264', 'h264', 'video/h264', 'h264', 'libx264', null, null),
	entry('h264-mp4', 'encode-mp4-h264', 'mp4', 'mp4', 'video/mp4', 'h264', 'libx264', 'aac', null),
	entry('mpeg2-video', 'encode-mpeg2-video', 'mpeg2video', 'm2v', 'video/mpeg', 'mpeg2video', 'mpeg2video', null, MPEG2_HD),
	entry('mpeg2-program', 'encode-mpeg2-program', 'vob', 'mpg', 'video/mpeg', 'mpeg2video', 'mpeg2video', 'mp2', MPEG2_HD),
	entry('mpeg2-transport', 'encode-mpeg2-transport', 'mpegts', 'ts', 'video/mp2t', 'mpeg2video', 'mpeg2video', 'mp2', MPEG2_HD),
] as const);

export type NativeLegacyVideoFormat = (typeof NATIVE_LEGACY_VIDEO_FORMATS)[number];
export type NativeLegacyVideoContainer = NativeLegacyVideoFormat['format'];

export function findNativeLegacyVideoFormat(id: unknown): NativeLegacyVideoFormat | undefined {
	return NATIVE_LEGACY_VIDEO_FORMATS.find((format) => format.id === id);
}

export function nativeLegacyVideoFormatForProfile(profile: unknown): NativeLegacyVideoFormat | undefined {
	return NATIVE_LEGACY_VIDEO_FORMATS.find((format) => format.profile === profile);
}
