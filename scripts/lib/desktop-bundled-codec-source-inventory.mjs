/* SPDX-License-Identifier: AGPL-3.0-only */

export const EXPECTED_ARCHIVE_KEYS = Object.freeze({
	ac3: ['ffmpeg:archive:ffmpeg-9.0.3.tar.xz', 'ffmpeg:detached-signature:ffmpeg-9.0.3.tar.xz.asc', 'ffmpeg:signing-key:ffmpeg-release-key.asc'],
	amr: ['opencore:archive:opencore-amr_0.1.6.orig.tar.gz', 'visualon:archive:vo-amrwbenc_0.1.3.orig.tar.gz'],
	flac: ['flac:archive:flac-1.5.0.tar.xz'],
	lame: ['lame:archive:lame-4.0.tar.gz'],
	mpg123: ['mpg123:archive:mpg123-1.33.7.tar.bz2', 'mpg123:detached-signature:mpg123-1.33.7.tar.bz2.sig', 'mpg123:signing-key:mpg123-1.33.7-signing-key.asc'],
	opus: ['ogg:archive:libogg-1.3.6.tar.xz', 'opus:archive:opus-1.6.1.tar.gz'],
	twolame: ['twolame:archive:twolame-0.4.0.tar.gz'],
	vorbis: ['ogg:archive:libogg-1.3.6.tar.xz', 'vorbis:archive:libvorbis-1.3.7.tar.xz'],
	wavpack: [],
});
export const EXPECTED_SUPPORT_FILES = Object.freeze([
	'scripts/build-ac3-wasm.sh',
	'scripts/build-amr-wasm.sh',
	'scripts/lib/bundled-codec-source-input.mjs',
	'scripts/lib/wavpack-wasm-toolchain.mjs',
]);
