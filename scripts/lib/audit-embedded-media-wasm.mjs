/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';

const root = resolve(import.meta.dirname, '../..');
const { values } = parseArgs({ options: {
	rebuild: { type: 'boolean' },
	'source-archive': { type: 'string' },
} });

function sha256(content) {
	return createHash('sha256').update(content).digest('hex');
}

export async function auditEmbeddedMediaWasm({ native, archiveName, outputName, base64, imports, exports }) {
	const manifest = JSON.parse(await readFile(join(root, native, 'source-manifest.json'), 'utf8'));
	const bytes = Buffer.from(base64, 'base64');
	for (const [file, digest] of Object.entries(manifest.localFiles)) {
		assert.equal(sha256(await readFile(join(root, file))), digest, file);
	}
	assert.equal(bytes.toString('base64'), base64);
	assert.equal(bytes.byteLength, manifest.wasm.byteLength);
	assert.equal(sha256(bytes), manifest.wasm.sha256);
	const module = new WebAssembly.Module(bytes);
	assert.deepEqual(WebAssembly.Module.imports(module).map(({ module, name }) => `${module}.${name}`).sort(), [...imports].sort());
	assert.deepEqual(WebAssembly.Module.exports(module).map(({ name }) => name).sort(), [
		'__indirect_function_table', '_emscripten_stack_restore', '_initialize', 'emscripten_stack_get_current',
		'free', 'malloc', 'memory', ...exports,
	].sort());

	if (values.rebuild) {
		const temporary = await mkdtemp(join(tmpdir(), 'soundscaper-media-wasm-'));
		try {
			const archive = values['source-archive'] ? await readFile(values['source-archive']) : await download(manifest);
			assert.equal(sha256(archive), manifest.archiveSha256);
			await writeFile(join(temporary, archiveName), archive);
			const uid = process.getuid && process.getgid ? ['--user', `${process.getuid()}:${process.getgid()}`] : [];
			await promisify(execFile)('docker', [
				'run', '--rm', '--network=none', '--memory=3g', '--cpus=2', ...uid,
				'--mount', `type=bind,source=${root},target=/work,readonly`,
				'--mount', `type=bind,source=${temporary},target=/build`, '--workdir', '/build',
				'--env', 'EM_CACHE=/build/emscripten-cache', manifest.toolchain,
				'sh', `/work/${native}/build.sh`,
			], { maxBuffer: 8 * 1024 ** 2 });
			assert.deepEqual(await readFile(join(temporary, outputName)), bytes);
		} finally {
			await rm(temporary, { recursive: true, force: true });
		}
	}
	console.log(`${values.rebuild ? 'Reproduced' : 'Verified'} the exact ${manifest.library} ${manifest.version} WASM.`);
}

async function download(manifest) {
	const response = await fetch(manifest.archiveUrl, { signal: AbortSignal.timeout(30_000) });
	if (!response.ok) throw new Error(`${manifest.library} download returned ${response.status}.`);
	return new Uint8Array(await response.arrayBuffer());
}
