#!/usr/bin/env node
/* SPDX-License-Identifier: AGPL-3.0-only */

import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import {
	LEGACY_AUDIO_SOURCE_PATH, LEGACY_AUDIO_WASM_FILE, readLegacyAudioSource, readLegacyAudioUpstream, sha256,
} from './lib/legacy-audio-source.mjs';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--output' || !args[1])) {
	throw new Error('Usage: build-legacy-audio-wasm.mjs [--output path]');
}
const destination = args[1] ? resolve(args[1]) : join(root, LEGACY_AUDIO_SOURCE_PATH, LEGACY_AUDIO_WASM_FILE);
const { manifest, localFiles } = await readLegacyAudioSource(root);
const upstream = await readLegacyAudioUpstream(manifest);
const temporary = await mkdtemp(join(tmpdir(), 'scape-legacy-audio-'));
try {
	for (const { path, bytes } of upstream) await writeFile(join(temporary, path), bytes, { flag: 'wx' });
	const archive = join(temporary, 'ffmpeg-9.0.3.tar.xz');
	const keyring = join(temporary, 'gpg');
	await mkdir(keyring, { mode: 0o700 });
	run('gpg', ['--batch', '--homedir', keyring, '--import', join(temporary, 'ffmpeg-devel.asc')]);
	const verification = run('gpg', ['--batch', '--homedir', keyring, '--status-fd=1', '--verify', `${archive}.asc`, archive], true);
	if (!verification.includes(`[GNUPG:] VALIDSIG ${manifest.ffmpeg.signingFingerprint} `)) throw new Error('Unexpected FFmpeg signing identity.');
	run('tar', ['-xJf', archive, '-C', temporary]);
	const build = join(temporary, 'ffmpeg-9.0.3');
	await mkdir(join(build, 'wrapper'));
	for (const { path, bytes } of localFiles.filter(entry => entry.path.startsWith(`${LEGACY_AUDIO_SOURCE_PATH}/native/`))) {
		await writeFile(join(build, 'wrapper', basename(path)), bytes, { flag: 'wx' });
	}
	const exported = manifest.wasm.exports.filter(name => name.startsWith('scala_')).map(name => `_${name}`);
	const link = [
		'wrapper/legacy_audio_decode.c', 'wrapper/legacy_audio_encode.c', 'wrapper/utc.c', '-I.',
		'libavformat/libavformat.a', 'libavcodec/libavcodec.a', 'libavutil/libavutil.a',
		'-O2', '-flto', '--no-entry', '-sSTANDALONE_WASM=1', '-sFILESYSTEM=0', '-sALLOW_MEMORY_GROWTH=1',
		'-sINITIAL_MEMORY=16777216', '-sMAXIMUM_MEMORY=134217728', '-sSTACK_SIZE=524288', '-sMALLOC=emmalloc',
		'-sASSERTIONS=0', '-sERROR_ON_UNDEFINED_SYMBOLS=1', `-sEXPORTED_FUNCTIONS=${exported.join(',')}`,
		'-Wl,--strip-all,--wrap=localtime_r,--wrap=mktime', '-o', LEGACY_AUDIO_WASM_FILE,
	];
	const sh = command => command.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(' ');
	run('docker', ['run', '--rm', '--network', 'none', '--memory', '3g', '--cpus', '4',
		'--user', `${process.getuid()}:${process.getgid()}`, '-v', `${build}:/build`, '-w', '/build',
		'-e', 'TZ=UTC', '-e', 'LC_ALL=C', '-e', `SOURCE_DATE_EPOCH=${manifest.toolchain.sourceDateEpoch}`,
		`${manifest.toolchain.dockerImage}@${manifest.toolchain.dockerImageDigest}`,
		'bash', '-ec', [
			sh(['patch', '-p1', '--input=wrapper/aac-lc-only.patch']),
			sh(['patch', '-p1', '--input=wrapper/mpeg-audio-stereo.patch']),
			sh(['emconfigure', './configure', ...manifest.configureArguments]),
			sh(['emmake', 'make', '-j4']), sh(['emcc', ...link]),
		].join(' && ')]);
	const output = join(build, LEGACY_AUDIO_WASM_FILE);
	const bytes = await readFile(output);
	const hash = sha256(bytes);
	process.stdout.write(`Built-in audio WASM: ${bytes.byteLength} bytes, SHA-256 ${hash}\n`);
	if (bytes.byteLength !== manifest.wasm.byteLength || hash !== manifest.wasm.sha256) {
		throw new Error('The rebuilt audio WASM does not match the reviewed bytes.');
	}
	await copyFile(output, destination);
} finally { await rm(temporary, { recursive: true, force: true }); }

function run(command, arguments_, capture = false) {
	const child = spawnSync(command, arguments_, { encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit' });
	if (child.error) throw child.error;
	if (child.status !== 0) throw new Error(`${command} exited with status ${child.status}.`);
	return child.stdout;
}
