/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import filesystem, { appendFile, copyFile, mkdir, mkdtemp, open, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { nativeChildFileIdentityFromStat } from '../desktop/native-child-file-identity.ts';
import { resolveSoundscaperProfessionalLinuxSystemRuntime } from '../desktop/soundscaper-professional-linux-system-runtime.ts';

const execute = promisify(execFile);

test('Linux loader resolution hashes bundled ELF effects without materializing the whole file', {
	skip: process.platform !== 'linux' || process.arch !== 'x64',
}, async context => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-bundled-elf-'));
	context.after(() => rm(root, { recursive: true, force: true }));
	const peerPath = join(root, 'soundscaper_professional_peer');
	const effects = join(root, 'runtime/effects');
	const effectPath = join(effects, 'soundscaper_juce_effects.clap');
	const sourcePath = join(root, 'effect.c');
	await mkdir(effects, { recursive: true });
	await copyFile(await realpath('/bin/true'), peerPath);
	await writeFile(sourcePath, 'extern int uuid_is_null(const unsigned char *); int effect(void) { unsigned char id[16] = {0}; return uuid_is_null(id); }\n');
	await execute('cc', ['-shared', '-fPIC', sourcePath, '-o', effectPath, '-l:libuuid.so.1']);
	await appendFile(effectPath, new Uint8Array(8 * 1024 * 1024).fill(91));
	const [peer, effect] = await Promise.all([descriptor(peerPath), descriptor(effectPath)]);
	const resolve = () => resolveSoundscaperProfessionalLinuxSystemRuntime({
		target: 'linux-x64', peer, runtimeClosure: [effect],
	});
	const originalOpen = filesystem.open;
	let materializedBytes = 0;
	const chunkBounds: (number | undefined)[] = [];
	const observe = context.mock.method(filesystem, 'open', async (...args: Parameters<typeof originalOpen>) => {
		const handle = await originalOpen(...args);
		if (args[0] === effectPath) {
			const read = handle.readFile.bind(handle);
			const stream = handle.createReadStream.bind(handle);
			context.mock.method(handle, 'readFile', async () => {
				const bytes = await read();
				materializedBytes += bytes.byteLength;
				return bytes;
			});
			context.mock.method(handle, 'createReadStream', (options?: Parameters<typeof stream>[0]) => {
				chunkBounds.push(options?.highWaterMark);
				return stream(options);
			});
		}
		return handle;
	});
	syncBuiltinESMExports();
	try {
		const runtime = await resolve();
		assert.deepEqual(runtime.runtimeClosure.find(({ path }) => path === effect.path), effect);
		assert.ok(runtime.runtimeClosure.some(({ path }) => /\/libuuid\.so\./u.test(path)));
		assert.equal(runtime.loaderArguments.some(argument => argument.includes(effects)), false);
		assert.equal(materializedBytes, 0, 'authenticating a bundled plug-in needs no full-file buffer');
		assert.deepEqual(chunkBounds, [64 * 1024]);
	} finally {
		observe.mock.restore();
		syncBuiltinESMExports();
	}

	const mutation = await open(effectPath, 'r+');
	try { await mutation.write(Uint8Array.of(92), 0, 1, effect.byteLength - 1); }
	finally { await mutation.close(); }
	assert.equal((await stat(effectPath)).size, effect.byteLength);
	await assert.rejects(resolve(), /bundled plug-in changed before ELF runtime resolution/u);
});

async function descriptor(path: string) {
	const [bytes, metadata] = await Promise.all([readFile(path), stat(path, { bigint: true })]);
	return Object.freeze({
		path: await realpath(path), byteLength: bytes.byteLength,
		sha256: createHash('sha256').update(bytes).digest('hex'), identity: nativeChildFileIdentityFromStat(metadata),
	});
}
