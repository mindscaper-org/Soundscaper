/* SPDX-License-Identifier: AGPL-3.0-only */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readBundledCodecSourceInput } from './bundled-codec-source-input.mjs';

export const MUSEPACK_SOURCE_PATH = 'src/common/editor/musepack';

export function verifyMusepackBytes(bytes, { byteLength, sha256 }, label) {
	const digest = hash(bytes);
	if (bytes.byteLength !== byteLength || digest !== sha256) {
		throw new Error(`${label}: found ${bytes.byteLength} bytes with SHA-256 ${digest}.`);
	}
}

export async function readMusepackSource(root) {
	const manifestPath = `${MUSEPACK_SOURCE_PATH}/source-manifest.json`;
	const manifestBytes = await readFile(join(root, manifestPath));
	const manifest = JSON.parse(manifestBytes);
	const files = await Promise.all(Object.entries(manifest.files).map(async ([path, pin]) => {
		const bytes = await readFile(join(root, path));
		if (hash(bytes) !== pin) throw new Error(`The Musepack source pin changed for ${path}.`);
		return { path, bytes };
	}));
	return { manifest, files: [{ path: manifestPath, bytes: manifestBytes }, ...files] };
}

export async function readMusepackArchive(archive) {
	const { name, url, byteLength } = archive;
	const bytes = await readBundledCodecSourceInput({ fileName: name, maximumBytes: byteLength, async readRemote() {
		const response = await fetch(url, { signal: AbortSignal.timeout(60_000), redirect: 'error' });
		if (!response.ok || !response.body) throw new Error(`Could not fetch ${name}.`);
		const reader = response.body.getReader();
		const data = new Uint8Array(byteLength);
		let offset = 0;
		try {
			for (;;) {
				const { value, done } = await reader.read();
				if (done) return data.subarray(0, offset);
				if (value.length > byteLength - offset) throw new Error(`Musepack source exceeds ${byteLength} bytes.`);
				data.set(value, offset);
				offset += value.length;
			}
		} finally { await reader.cancel(); }
	} });
	verifyMusepackBytes(bytes, archive, name);
	return bytes;
}

function hash(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
