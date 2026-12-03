/* SPDX-License-Identifier: AGPL-3.0-only */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { prepareSndfileSource, SNDFILE_VERSION } from './lib/sndfile-source.mjs';

const dockerImage = 'emscripten/emsdk:3.1.64@sha256:8847dad4171ebc8a53d9ae5cda86a2546ef5b2e68834c14dc1ba2b2962e125cc';
const expectedArtifacts = Object.freeze({
	'sndfile-codec.wasm': { byteLength: 470930, sha256: '5e54ff65cc95ed702a743e177abafca09a15b3ea1a517d40439d53562d573905' },
	'sndfile-codec.mjs': { byteLength: 14792, sha256: 'c7896203afdd9c5a4cec3a6694204498aab90481395efe6b709f5596d7ba62b3' },
});
const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));
const { values } = parseArgs({ options: {
	'source-archive-root': { type: 'string' },
	output: { type: 'string', default: 'private/sndfile-wasm' },
} });
const output = resolve(repositoryRoot, values.output);
const temporary = await mkdtemp(join(tmpdir(), 'soundscaper-sndfile-wasm-'));
const user = process.getuid && process.getgid ? ['--user', `${process.getuid()}:${process.getgid()}`] : [];
const run = promisify(execFile);

try {
	await prepareSndfileSource({ repositoryRoot, directory: temporary,
		sourceArchiveRoot: values['source-archive-root'] ? resolve(values['source-archive-root']) : undefined });
	const container = await run('docker', [
		'run', '--rm', '--network=none', '--memory=3g', '--cpus=2', ...user,
		'--mount', `type=bind,source=${repositoryRoot},target=/work,readonly`,
		'--mount', `type=bind,source=${temporary},target=/build`, '--workdir', '/build',
		'--env', 'EM_CACHE=/build/cache', '--env', 'SOURCE_DATE_EPOCH=1691884800', dockerImage, 'sh', '-ec', `
			emcmake cmake -S /build/libsndfile-${SNDFILE_VERSION} -B /build/compile \
				-DCMAKE_BUILD_TYPE=Release -DCMAKE_C_FLAGS_RELEASE='-O3 -flto -msimd128 -DNDEBUG' \
				-DBUILD_SHARED_LIBS=OFF -DBUILD_TESTING=OFF -DBUILD_PROGRAMS=OFF -DBUILD_EXAMPLES=OFF \
				-DENABLE_EXTERNAL_LIBS=OFF -DENABLE_MPEG=OFF -DENABLE_CPACK=OFF
			cmake --build /build/compile --parallel 2 --target sndfile
			emcc /work/native/sndfile-tool/wasm.c /work/native/sndfile-tool/codec.c /build/compile/libsndfile.a \
				-I/build/compile/include -I/build/libsndfile-${SNDFILE_VERSION}/include \
				-O3 -flto -msimd128 --no-entry -fno-fast-math -sFILESYSTEM=0 \
				-sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=worker \
				-sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=16777216 -sMAXIMUM_MEMORY=67108864 \
				-sSTACK_SIZE=524288 -Wl,--strip-all -o /build/sndfile-codec.mjs
		`,
	], { maxBuffer: 8 * 1024 * 1024 });
	process.stdout.write(container.stdout);
	const files = {};
	for (const [name, expected] of Object.entries(expectedArtifacts)) {
		const bytes = await readFile(join(temporary, name));
		const actual = { byteLength: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') };
		if (actual.byteLength !== expected.byteLength || actual.sha256 !== expected.sha256) {
			throw new Error(`${name} differs from the pinned build: ${JSON.stringify(actual)}`);
		}
		files[name] = actual;
	}
	await mkdir(output, { recursive: true });
	for (const name of Object.keys(files)) await copyFile(join(temporary, name), join(output, name));
	const manifest = { libsndfile: SNDFILE_VERSION, dockerImage, files };
	await writeFile(join(output, 'manifest.json'), `${JSON.stringify(manifest, null, '\t')}\n`);
	console.log(JSON.stringify({ output, ...manifest }, null, '\t'));
} catch (error) {
	if (error && typeof error === 'object' && 'stderr' in error) process.stderr.write(String(error.stderr));
	throw error;
} finally { await rm(temporary, { recursive: true, force: true }); }
