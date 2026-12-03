#!/usr/bin/env node
/* SPDX-License-Identifier: AGPL-3.0-only */

import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readWmvSourceManifest, readWmvUpstream, sha256, WMV_SOURCE_PATH } from './lib/wmv-source.mjs';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--output' || !args[1])) {
	throw new Error('Usage: build-wmv-wasm.mjs [--output path]');
}
const destination = args[1] ? resolve(args[1]) : join(root, WMV_SOURCE_PATH, 'wmv.wasm');
const { manifest, local, buildFiles } = await readWmvSourceManifest(root);
const upstream = await readWmvUpstream(manifest);
const temporary = await mkdtemp(join(tmpdir(), 'framescaper-wmv-'));
try {
	for (const { path, bytes } of upstream) await writeFile(join(temporary, path), bytes, { flag: 'wx' });
	const archive = join(temporary, 'ffmpeg-9.0.3.tar.xz');
	const keyring = join(temporary, 'gpg');
	await mkdir(keyring, { mode: 0o700 });
	run('gpg', ['--batch', '--homedir', keyring, '--import', join(temporary, 'ffmpeg-devel.asc')]);
	const verification = run('gpg', ['--batch', '--homedir', keyring, '--status-fd=1', '--verify', `${archive}.asc`, archive], true);
	if (!verification.includes(`[GNUPG:] VALIDSIG ${manifest.ffmpeg.signingFingerprint} `)) throw new Error('Unexpected FFmpeg signing identity.');
	run('tar', ['-xJf', archive, '-C', temporary]);
	run('tar', ['-xzf', join(temporary, 'libvpx-1.16.0.tar.gz'), '-C', temporary]);
	const build = join(temporary, 'ffmpeg-9.0.3');
	await mkdir(join(build, 'native'));
	for (const { path, bytes } of local.filter(entry => entry.path.startsWith('native/'))) {
		await writeFile(join(build, path), bytes, { flag: 'wx' });
	}
	const patch = buildFiles.find(({ path }) => path.endsWith('/aac-lc-only.patch'));
	if (!patch) throw new Error('The pinned AAC-LC-only patch is absent.');
	const patchPath = join(temporary, 'aac-lc-only.patch');
	await writeFile(patchPath, patch.bytes, { flag: 'wx' });
	run('patch', ['-d', build, '-p1', '-i', patchPath]);
	const exported = manifest.wasm.exports.filter(name => name.startsWith('scv_')).map(name => `_${name}`);
	const link = [
		'native/wmv_encode.c', 'native/utc.c', 'native/legacy_video_input.c', 'native/legacy_video_audio.c', '-I.',
		'libavfilter/libavfilter.a', 'libavformat/libavformat.a', 'libavcodec/libavcodec.a', 'libswresample/libswresample.a',
		'libswscale/libswscale.a', 'libavutil/libavutil.a', '/workspace/vpx/lib/libvpx.a',
		'-O2', '-flto', '--no-entry', '-sSTANDALONE_WASM=1', '-sSUPPORT_LONGJMP=wasm', '-sFILESYSTEM=0', '-sALLOW_MEMORY_GROWTH=1',
		'-sINITIAL_MEMORY=16777216', '-sMAXIMUM_MEMORY=268435456', '-sSTACK_SIZE=524288', '-sMALLOC=emmalloc',
		'-sASSERTIONS=0', '-sERROR_ON_UNDEFINED_SYMBOLS=1', `-sEXPORTED_FUNCTIONS=${JSON.stringify(exported)}`,
		'-Wl,--strip-all,--wrap=localtime_r,--wrap=mktime', '-o', 'wmv.wasm',
	];
	const sh = command => command.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(' ');
	run('docker', ['run', '--rm', '--network', 'none', '--memory', '3g', '--cpus', '4',
		'--user', `${process.getuid()}:${process.getgid()}`, '-v', `${temporary}:/workspace`, '-w', '/workspace',
		'-e', 'TZ=UTC', '-e', 'LC_ALL=C', '-e', `SOURCE_DATE_EPOCH=${manifest.toolchain.sourceDateEpoch}`,
		`${manifest.toolchain.dockerImage}@${manifest.toolchain.dockerImageDigest}`,
		'bash', '-ec', [
			'cd /workspace/libvpx-1.16.0',
			sh(['env', 'AR=emar', 'CC=emcc', 'CXX=em++', 'LD=emcc', 'NM=emnm', 'RANLIB=emranlib', './configure', ...manifest.libvpx.configureArguments]),
			sh(['make', '-j4']), sh(['make', 'install']), 'cd /workspace/ffmpeg-9.0.3',
			sh(['emconfigure', './configure', ...manifest.configureArguments]), sh(['emmake', 'make', '-j4']), sh(['emcc', ...link]),
		].join(' && ')]);
	const output = join(build, 'wmv.wasm');
	const bytes = await readFile(output);
	const hash = sha256(bytes);
	process.stdout.write(`WMV WASM: ${bytes.byteLength} bytes, SHA-256 ${hash}\n`);
	if (bytes.byteLength !== manifest.wasm.byteLength || hash !== manifest.wasm.sha256) throw new Error('The rebuilt WMV WASM does not match the reviewed bytes.');
	await copyFile(output, destination);
} finally { await rm(temporary, { recursive: true, force: true }); }

function run(command, arguments_, capture = false) {
	const child = spawnSync(command, arguments_, { encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit' });
	if (child.error) throw child.error;
	if (child.status !== 0) throw new Error(`${command} exited with status ${child.status}.`);
	return child.stdout;
}
