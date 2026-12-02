#!/usr/bin/env node
/* SPDX-License-Identifier: AGPL-3.0-only */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readBundledCodecSourceInput } from './lib/bundled-codec-source-input.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const codecDirectory = join(root, 'src/common/editor/ac3');
const manifest = JSON.parse(await readFile(join(codecDirectory, 'source-manifest.json'), 'utf8'));
const output = process.argv[2] === '--output' ? resolve(process.argv[3]) : join(codecDirectory, manifest.wasm.path);
const build = await mkdtemp(join(tmpdir(), 'soundscaper-ac3-'));
const digest = value => createHash('sha256').update(value).digest('hex');
try {
	const files = await Promise.all([
		acquire('ffmpeg-9.0.3.tar.xz', 'archive'),
		acquire('ffmpeg-9.0.3.tar.xz.asc', 'signature'),
		acquire('ffmpeg-release-key.asc', 'signingKey'),
	]);
	const [archive, signature, key] = files;
	const gpgDirectory = join(build, 'gpg');
	await mkdir(gpgDirectory, { mode: 0o700 });
	const gpg = (args, print = false) => run('gpg', ['--batch', '--homedir', gpgDirectory, ...args], { capture: print });
	gpg(['--import', key]);
	const verified = gpg(['--status-fd', '1', '--verify', signature, archive], true);
	if (!verified.split('\n').some(line => line.startsWith(`[GNUPG:] VALIDSIG ${manifest.ffmpeg.fingerprint} `))) {
		throw new Error('The AC-3 source signature does not match the pinned FFmpeg release key.');
	}
	const wasm = join(build, 'ac3.wasm');
	run('bash', [join(root, 'scripts/build-ac3-wasm.sh'), wasm], { env: { ...process.env, SCAPE_AC3_SOURCE_ARCHIVE: archive } });
	const bytes = await readFile(wasm);
	if (bytes.byteLength !== manifest.wasm.byteLength || digest(bytes) !== manifest.wasm.sha256) {
		throw new Error(`The AC-3 build differs from its pinned payload (${bytes.byteLength} bytes, SHA-256 ${digest(bytes)}).`);
	}
	await writeFile(output, bytes);
} finally { await rm(build, { recursive: true, force: true }); }

async function acquire(fileName, prefix) {
	const maximumBytes = manifest.ffmpeg[`${prefix}Bytes`];
	const bytes = await readBundledCodecSourceInput({ fileName, maximumBytes, readRemote: async () => {
		const response = await fetch(manifest.ffmpeg[`${prefix}Url`], { signal: AbortSignal.timeout(60_000) });
		if (!response.ok) throw new Error(`AC-3 build source request returned HTTP ${response.status}.`);
		return new Uint8Array(await response.arrayBuffer());
	} });
	if (bytes.byteLength !== maximumBytes || digest(bytes) !== manifest.ffmpeg[`${prefix}Sha256`]) {
		throw new Error(`AC-3 build input ${fileName} does not match its pin.`);
	}
	const path = join(build, fileName);
	await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
	return path;
}

function run(command, args, { env = process.env, capture = false } = {}) {
	const result = spawnSync(command, args, { env, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit' });
	if (result.error) throw result.error;
	if (result.status !== 0) throw new Error(`AC-3 build command ${command} failed with status ${result.status}.`);
	return result.stdout ?? '';
}
