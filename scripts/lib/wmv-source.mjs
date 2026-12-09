/* SPDX-License-Identifier: AGPL-3.0-only */

import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readBundledCodecSourceInput } from './bundled-codec-source-input.mjs';

export const WMV_SOURCE_PATH = 'src/common/editor/wmv';
export const WMV_LOCAL_FILES = Object.freeze([
	'native/wmv_encode.c', 'native/utc.c', 'native/legacy_video_input.h', 'native/legacy_video_input.c',
	'native/legacy_video_audio.c', 'NOTICE.md', 'licenses/FFMPEG-LGPL-2.1.txt', 'licenses/LIBVPX.txt', 'licenses/LIBVPX-PATENTS.txt',
]);
const WMV_BUILD_FILES = Object.freeze([
	'LICENSE',
	'scripts/build-wmv-wasm.mjs',
	'scripts/lib/wmv-source.mjs',
	'scripts/lib/bundled-codec-source-input.mjs',
	'src/common/editor/wmv/wmv-payload-evidence.ts',
	'src/common/editor/legacy-audio/native/aac-lc-only.patch',
	'src/common/editor/staffpad/licenses/EMSCRIPTEN.txt',
	'src/common/editor/staffpad/licenses/COMPILER_RT.txt',
	'src/common/editor/staffpad/licenses/MUSL.txt',
	'src/common/editor/staffpad/licenses/LIBCXX.txt',
	'src/common/editor/staffpad/licenses/LIBCXXABI.txt',
]);

export function sha256(bytes) { return createHash('sha256').update(bytes).digest('hex'); }

export async function readWmvSourceManifest(root) {
	const sourceRoot = join(root, WMV_SOURCE_PATH);
	const manifestBytes = await regularFile(join(sourceRoot, 'source-manifest.json'));
	const manifest = JSON.parse(manifestBytes);
	if (manifest.schemaVersion !== 1
		|| JSON.stringify(manifest.localFiles.map(entry => entry.path)) !== JSON.stringify(WMV_LOCAL_FILES)
		|| JSON.stringify(manifest.buildFiles.map(entry => entry.path)) !== JSON.stringify(WMV_BUILD_FILES)) {
		throw new Error('The WMV source inventory is inexact.');
	}
	const [local, buildFiles] = await Promise.all([
		readPinnedFiles(sourceRoot, manifest.localFiles), readPinnedFiles(root, manifest.buildFiles),
	]);
	return { manifest, manifestBytes, local, buildFiles };
}

export async function readWmvUpstream(manifest, download = downloadWmvSource) {
	const { ffmpeg, libvpx } = manifest;
	const inputs = [
		['ffmpeg-9.0.3.tar.xz', ffmpeg.archiveUrl, 12_088_292, ffmpeg.archiveSha256],
		['ffmpeg-9.0.3.tar.xz.asc', ffmpeg.signatureUrl, 520, ffmpeg.signatureSha256],
		['ffmpeg-devel.asc', ffmpeg.signingKeyUrl, 1709, ffmpeg.signingKeySha256],
		['libvpx-1.16.0.tar.gz', libvpx.archiveUrl, libvpx.byteLength, libvpx.archiveSha256],
	];
	return Promise.all(inputs.map(async ([path, url, length, digest]) => {
		const bytes = await readBundledCodecSourceInput({
			fileName: path, maximumBytes: length,
			async readRemote() {
				try { return await download(url, length); }
				catch (error) { throw new Error(`Could not fetch WMV source ${path} from ${url}.`, { cause: error }); }
			},
		});
		if (bytes.byteLength !== length || sha256(bytes) !== digest) throw new Error(`The WMV source input does not match its pin: ${path}.`);
		return { path, bytes };
	}));
}

async function downloadWmvSource(url, length) {
	const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60_000) });
	if (!response.ok || !response.body) throw new Error(`WMV source download failed: HTTP ${response.status}.`);
	const reader = response.body.getReader();
	const body = new Uint8Array(length);
	let offset = 0;
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			if (value.byteLength > body.length - offset) throw new Error(`The WMV source input exceeds its ${length}-byte bound.`);
			body.set(value, offset);
			offset += value.byteLength;
		}
	} finally { await reader.cancel(); }
	return body.subarray(0, offset);
}

export async function readWmvPayload(root, manifest) {
	const bytes = await regularFile(join(root, WMV_SOURCE_PATH, 'wmv.wasm'));
	if (manifest.wasm.path !== 'wmv.wasm' || bytes.byteLength !== manifest.wasm.byteLength || sha256(bytes) !== manifest.wasm.sha256) {
		throw new Error('The WMV artifact does not match its source manifest.');
	}
	return bytes;
}

async function readPinnedFiles(root, files) {
	return Promise.all(files.map(async ({ path, sha256: expected }) => {
		const bytes = await regularFile(join(root, path));
		if (sha256(bytes) !== expected) throw new Error(`The WMV source pin changed for ${path}.`);
		return { path, bytes };
	}));
}

async function regularFile(path) {
	const metadata = await lstat(path);
	if (!metadata.isFile() || metadata.isSymbolicLink()) throw new Error(`The WMV input is not a regular file: ${path}.`);
	return readFile(path);
}
