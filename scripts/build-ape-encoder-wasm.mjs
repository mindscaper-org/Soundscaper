/* SPDX-License-Identifier: AGPL-3.0-only */

import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { APE_SOURCE_PATH, APE_WASM_NAME, digest, readApeCodecSource, readApeCodecUpstream } from './lib/ape-codec-source.mjs';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--output' || !args[1])) throw new Error('Usage: build-ape-encoder-wasm.mjs [--output path]');
const destination = args[1] ? resolve(args[1]) : join(root, APE_SOURCE_PATH, APE_WASM_NAME);
const { manifest, files } = await readApeCodecSource(root);
const sdk = await readApeCodecUpstream(manifest);
const temporary = await mkdtemp(join(tmpdir(), 'scape-ape-encoder-'));
try {
	const archive = join(temporary, manifest.sdk.fileName);
	const build = join(temporary, 'build');
	await writeFile(archive, sdk, { flag: 'wx' });
	await mkdir(join(build, 'scape'), { recursive: true });
	execFileSync('unzip', ['-q', archive, 'Source/MACLib/*', 'Source/Shared/*', '-d', build], { stdio: 'inherit' });
	for (const { path, bytes } of files.filter(file => file.path.startsWith(`${APE_SOURCE_PATH}/native/`))) {
		await writeFile(join(build, 'scape', basename(path)), bytes, { flag: 'wx' });
	}
	const { dockerImage, dockerImageDigest, sourceDateEpoch } = manifest.toolchain;
	execFileSync('docker', ['run', '--rm', '--network', 'none', '--memory', '3g', '--cpus', '4',
		'--user', `${process.getuid()}:${process.getgid()}`, '-v', `${build}:/build`, '-w', '/build',
		'-e', 'TZ=UTC', '-e', 'LC_ALL=C', '-e', `SOURCE_DATE_EPOCH=${sourceDateEpoch}`,
		`${dockerImage}@${dockerImageDigest}`, 'sh', 'scape/build.sh'], { stdio: 'inherit' });
	const wasm = await readFile(join(build, APE_WASM_NAME));
	const hash = digest(wasm);
	process.stdout.write(`APE encoder WASM: ${wasm.length} bytes, SHA-256 ${hash}\n`);
	if (wasm.length !== manifest.wasm.byteLength || hash !== manifest.wasm.sha256) throw new Error('The rebuilt APE encoder differs from the reviewed WASM bytes.');
	await writeFile(destination, wasm, { mode: 0o644 });
} finally { await rm(temporary, { recursive: true, force: true }); }
