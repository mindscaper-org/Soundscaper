/* SPDX-License-Identifier: AGPL-3.0-only */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { prepareSndfileSource, SNDFILE_VERSION } from './lib/sndfile-source.mjs';

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));
const { dockerImage, files: expectedArtifacts } = JSON.parse(await readFile(
	join(repositoryRoot, 'src/common/editor/sndfile/source-manifest.json'), 'utf8',
));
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
		'--env', 'EM_CACHE=/build/cache', '--env', 'SOURCE_DATE_EPOCH=1691884800', dockerImage, 'sh', '/work/native/sndfile-tool/build-wasm.sh', SNDFILE_VERSION,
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
