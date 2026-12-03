#!/usr/bin/env node
/* SPDX-License-Identifier: AGPL-3.0-only */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readBundledCodecSourceInput } from './lib/bundled-codec-source-input.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const codecRoot = join(root, 'src/common/editor/wma');
const manifest = JSON.parse(await readFile(join(codecRoot, 'source-manifest.json'), 'utf8'));
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--output' || !args[1])) {
	throw new Error('Usage: build-wma-wasm.mjs [--output path]');
}
const destination = args[1] ? resolve(args[1]) : join(codecRoot, 'wma.wasm');
const source = manifest.ffmpeg;
const archive = 'ffmpeg-9.0.3.tar.xz';
const signature = 'ffmpeg-9.0.3.tar.xz.asc';
const key = 'ffmpeg-devel.asc';
const temporary = await mkdtemp(join(tmpdir(), 'soundscaper-wma-'));
try {
	const inputs = await Promise.all([
		input(archive, source.archiveUrl, source.archiveSha256, 12_088_292),
		input(signature, source.signatureUrl, source.signatureSha256, 520),
		input(key, source.signingKeyUrl, source.signingKeySha256, 1709),
	]);
	for (const [index, file] of [archive, signature, key].entries()) await writeFile(join(temporary, file), inputs[index], { flag: 'wx' });
	const keyring = join(temporary, 'gpg');
	await mkdir(keyring, { mode: 0o700 });
	run('gpg', ['--batch', '--homedir', keyring, '--import', join(temporary, key)]);
	const verification = run('gpg', ['--batch', '--homedir', keyring, '--status-fd=1', '--verify',
		join(temporary, signature), join(temporary, archive)], true);
	if (!verification.includes(`[GNUPG:] VALIDSIG ${source.signingFingerprint} `)) throw new Error('Unexpected FFmpeg signing identity.');
	run('tar', ['-xJf', join(temporary, archive), '-C', temporary]);
	const build = join(temporary, 'ffmpeg-9.0.3');
	await mkdir(join(build, 'wrapper'));
	for (const name of ['wma.h', 'wma_decode.c', 'wma_encode.c', 'utc.c']) {
		const path = `native/${name}`;
		const bytes = await readFile(join(codecRoot, path));
		if (digest(bytes) !== manifest.localFiles.find(file => file.path === path)?.sha256) throw new Error(`WMA source evidence changed for ${path}.`);
		await writeFile(join(build, 'wrapper', name), bytes, { flag: 'wx' });
	}
	const exports = manifest.wasm.requiredExports.filter(name => name.startsWith('scw_')).map(name => `_${name}`);
	const link = [
		'wrapper/wma_decode.c', 'wrapper/wma_encode.c', 'wrapper/utc.c', '-I.',
		'libavformat/libavformat.a', 'libavcodec/libavcodec.a', 'libavutil/libavutil.a',
		'-O2', '-flto', '--no-entry', '-sSTANDALONE_WASM=1', '-sFILESYSTEM=0', '-sALLOW_MEMORY_GROWTH=1',
		'-sINITIAL_MEMORY=8388608', '-sMAXIMUM_MEMORY=67108864', '-sSTACK_SIZE=524288', '-sMALLOC=emmalloc',
		'-sASSERTIONS=0', '-sERROR_ON_UNDEFINED_SYMBOLS=1', `-sEXPORTED_FUNCTIONS=${JSON.stringify(exports)}`,
		'-Wl,--strip-all,--wrap=localtime_r,--wrap=mktime', '-o', 'wma.wasm',
	];
	const sh = command => command.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(' ');
	run('docker', ['run', '--rm', '--network', 'none', '--memory', '3g', '--cpus', '4',
		'--user', `${process.getuid()}:${process.getgid()}`, '-v', `${build}:/build`, '-w', '/build',
		'-e', 'TZ=UTC', '-e', 'LC_ALL=C', '-e', `SOURCE_DATE_EPOCH=${manifest.toolchain.sourceDateEpoch}`,
		`${manifest.toolchain.dockerImage}@${manifest.toolchain.dockerImageDigest}`,
		'bash', '-ec', [
			sh(['emconfigure', './configure', ...manifest.configureArguments]),
			sh(['emmake', 'make', '-j4']), sh(['emcc', ...link]),
		].join(' && ')]);
	const output = join(build, 'wma.wasm');
	const bytes = await readFile(output);
	const hash = digest(bytes);
	process.stdout.write(`WMA WASM: ${bytes.byteLength} bytes, SHA-256 ${hash}\n`);
	if (bytes.byteLength !== manifest.wasm.byteLength || hash !== manifest.wasm.sha256) throw new Error('The rebuilt WMA WASM does not match the reviewed bytes.');
	await copyFile(output, destination);
} finally {
	await rm(temporary, { recursive: true, force: true });
}

async function input(fileName, url, sha256, byteLength) {
	const bytes = await readBundledCodecSourceInput({
		fileName, maximumBytes: byteLength,
		async readRemote() {
			const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60_000) });
			if (!response.ok) throw new Error(`Could not fetch ${fileName}.`);
			return new Uint8Array(await response.arrayBuffer());
		},
	});
	if (bytes.byteLength !== byteLength || digest(bytes) !== sha256) throw new Error(`Unexpected ${fileName} identity.`);
	return bytes;
}

function digest(bytes) { return createHash('sha256').update(bytes).digest('hex'); }

function run(command, arguments_, capture = false) {
	const child = spawnSync(command, arguments_, { encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit' });
	if (child.error) throw child.error;
	if (child.status !== 0) throw new Error(`${command} exited with status ${child.status}.`);
	return child.stdout;
}
