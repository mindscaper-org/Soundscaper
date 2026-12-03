/* SPDX-License-Identifier: AGPL-3.0-only */

import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readBundledCodecSourceInput } from './bundled-codec-source-input.mjs';

export const LEGACY_AUDIO_SOURCE_PATH = 'src/common/editor/legacy-audio';
export const LEGACY_AUDIO_WASM_FILE = 'legacy-audio.wasm';
export function sha256(bytes) { return createHash('sha256').update(bytes).digest('hex'); }

export async function readLegacyAudioSource(repositoryRoot) {
	const root = join(repositoryRoot, LEGACY_AUDIO_SOURCE_PATH);
	const manifestBytes = await regularFile(join(root, 'source-manifest.json'));
	const manifest = JSON.parse(manifestBytes);
	if (manifest.schemaVersion !== 1 || manifest.wasm.path !== LEGACY_AUDIO_WASM_FILE) {
		throw new Error('Invalid built-in audio source manifest.');
	}
	const localFiles = await Promise.all(manifest.files.map(async ({ path, sha256: expected }) => {
		const bytes = await regularFile(join(repositoryRoot, path));
		if (sha256(bytes) !== expected) throw new Error(`The built-in audio source pin changed for ${path}.`);
		return { path, bytes };
	}));
	return { manifest, manifestBytes, localFiles };
}

export async function readLegacyAudioUpstream(manifest) {
	const { ffmpeg } = manifest;
	const inputs = [
		['ffmpeg-9.0.3.tar.xz', ffmpeg.archiveUrl, 12_088_292, ffmpeg.archiveSha256],
		['ffmpeg-9.0.3.tar.xz.asc', ffmpeg.signatureUrl, 520, ffmpeg.signatureSha256],
		['ffmpeg-devel.asc', ffmpeg.signingKeyUrl, 1709, ffmpeg.signingKeySha256],
	];
	return Promise.all(inputs.map(async ([path, url, length, digest]) => {
		const bytes = await readBundledCodecSourceInput({
			fileName: path,
			maximumBytes: length,
			async readRemote() {
				const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60_000) });
				if (!response.ok || !response.body) throw new Error(`Could not fetch ${path}.`);
				const reader = response.body.getReader();
				const body = new Uint8Array(length);
				let offset = 0;
				try {
					for (;;) {
						const { value, done } = await reader.read();
						if (done) break;
						if (value.byteLength > body.length - offset) throw new Error(`Upstream input exceeds its byte bound: ${path}.`);
						body.set(value, offset);
						offset += value.byteLength;
					}
				} finally { await reader.cancel(); }
				return body.subarray(0, offset);
			},
		});
		if (bytes.byteLength !== length || sha256(bytes) !== digest) {
			throw new Error(`The built-in audio upstream source does not match its pin: ${path}.`);
		}
		return { path, bytes };
	}));
}

export async function readLegacyAudioPayload(path, manifest) {
	const bytes = await regularFile(path);
	if (bytes.byteLength !== manifest.wasm.byteLength || sha256(bytes) !== manifest.wasm.sha256) {
		throw new Error('The built-in audio payload does not match its source manifest.');
	}
	return bytes;
}

async function regularFile(path) {
	const metadata = await lstat(path);
	if (!metadata.isFile() || metadata.isSymbolicLink()) throw new Error(`Codec input must be a regular file: ${path}.`);
	return readFile(path);
}
