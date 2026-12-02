#!/usr/bin/env node
/* SPDX-License-Identifier: AGPL-3.0-only */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readBundledCodecSourceInput } from './lib/bundled-codec-source-input.mjs';

const [flag, file, ...extra] = process.argv.slice(2);
if (flag !== undefined && (flag !== '--output' || !file || extra.length)) {
	throw new TypeError('Expected --output followed by the AMR WASM destination.');
}
const codec = new URL('../src/common/editor/amr/', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('source-manifest.json', codec), 'utf8'));
const script = fileURLToPath(new URL('./build-amr-wasm.sh', import.meta.url));
const build = await mkdtemp(join(tmpdir(), 'soundscaper-amr-'));

try {
	await acquire('opencore-amr_0.1.6.orig.tar.gz', manifest.opencore);
	await acquire('vo-amrwbenc_0.1.3.orig.tar.gz', manifest.visualon);
	const wasm = join(build, 'amr.wasm');
	const result = spawnSync('bash', [script, build, wasm], { stdio: 'inherit' });
	if (result.error) throw result.error;
	if (result.status !== 0) throw new Error('The pinned AMR WebAssembly build failed.');
	const bytes = await readFile(wasm);
	verify(bytes, manifest.wasm.byteLength, manifest.wasm.sha256, 'AMR WebAssembly build');
	await writeFile(file ? resolve(file) : new URL(manifest.wasm.path, codec), bytes);
} finally { await rm(build, { recursive: true, force: true }); }

async function acquire(fileName, source) {
	const bytes = await readBundledCodecSourceInput({ fileName, maximumBytes: source.archiveBytes, readRemote: async () => {
		const response = await fetch(source.archiveUrl, { signal: AbortSignal.timeout(60_000) });
		if (!response.ok) throw new Error(`AMR build source request returned HTTP ${response.status}.`);
		return new Uint8Array(await response.arrayBuffer());
	} });
	verify(bytes, source.archiveBytes, source.archiveSha256, fileName);
	await writeFile(join(build, fileName), bytes, { flag: 'wx', mode: 0o600 });
}

function verify(bytes, byteLength, sha256, label) {
	const actual = createHash('sha256').update(bytes).digest('hex');
	if (bytes.byteLength !== byteLength || actual !== sha256) {
		throw new Error(`${label} differs from its pin (${bytes.byteLength} bytes, SHA-256 ${actual}).`);
	}
}
