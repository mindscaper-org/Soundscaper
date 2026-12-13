/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { execFile, spawn, type SpawnOptions } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import {
	createSoundscaperDeliveryFilesystemProcessAuthority,
	SoundscaperDeliveryFilesystemProcessError,
} from '../desktop/soundscaper-delivery-filesystem-process.ts';
import { observeSoundscaperDeliveryRoot } from '../desktop/soundscaper-delivery-root.ts';
import { nativeTestFixtureRecipe } from '../scripts/lib/node-native-test-fixture-recipes.ts';

const execute = promisify(execFile);

test('Linux native final inspection refuses a same-size edit after the bytes were read', {
	skip: process.platform !== 'linux', timeout: 30_000,
}, async context => {
	const temporary = await mkdtemp(join(tmpdir(), 'soundscaper-delivery-final-snapshot-'));
	context.after(() => rm(temporary, { recursive: true, force: true }));
	const wrap = join(temporary, 'edit-during-read.cpp');
	const executablePath = join(temporary, 'soundscaper_delivery_fs');
	await writeFile(wrap, EDIT_DURING_READ);
	const recipe = nativeTestFixtureRecipe('delivery-filesystem', resolve(import.meta.dirname, '..'), process.env);
	await execute(recipe.compiler, [...recipe.arguments, ...recipe.sources, wrap, '-Wl,--wrap=pread', '-o', executablePath]);
	const observed = await observeSoundscaperDeliveryRoot(temporary);
	const root = {
		grantId: '4'.repeat(48), rootPath: observed.canonicalPath,
		volumeIdentity: observed.volumeIdentity, directoryIdentity: observed.directoryIdentity,
		authorizedAtMs: 1, revokedAtMs: null,
	};
	const fileName = 'final.wav';
	const path = join(root.rootPath, fileName);
	const original = Uint8Array.of(1, 2, 3, 4);
	await writeFile(path, original);
	await utimes(path, 946684800, 946684800);
	const before = await stat(path, { bigint: true });
	let edit = false;
	const authority = createSoundscaperDeliveryFilesystemProcessAuthority({
		executablePath,
		spawnProcess: ((command: string, args: readonly string[], options: SpawnOptions) => spawn(command, args, {
			...options, env: edit ? { ...process.env, SCAPE_TEST_DELIVERY_EDIT_DURING_READ: path } : process.env,
		})) as typeof spawn,
	});
	const inspect = () => authority.inspectFinal(root, fileName, () => undefined);
	const expected = await inspect();
	assert.deepEqual(expected, {
		byteLength: original.length, sha256: createHash('sha256').update(original).digest('hex'),
		volumeIdentity: root.volumeIdentity, fileIdentity: `inode:${before.ino.toString(16)}`,
	});
	edit = true;
	const [mutating] = await Promise.allSettled([inspect()]);
	const after = await stat(path, { bigint: true });
	assert.equal(after.ino, before.ino);
	assert.equal(after.size, before.size);
	assert.equal(after.mtimeNs, before.mtimeNs);
	assert.notEqual(after.ctimeNs, before.ctimeNs);
	const changed = Uint8Array.of(91, 2, 3, 4);
	assert.deepEqual(new Uint8Array(await readFile(path)), changed);
	assert.ok(mutating?.status === 'rejected', 'inspection must refuse the old digest after an in-place edit');
	assert.ok(mutating.reason instanceof SoundscaperDeliveryFilesystemProcessError);
	assert.equal(mutating.reason.code, 'final-identity-mismatch');
	edit = false;
	assert.deepEqual(await inspect(), { ...expected, sha256: createHash('sha256').update(changed).digest('hex') });
});

const EDIT_DURING_READ = `
#include <cerrno>
#include <cstdlib>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

extern "C" ssize_t __real_pread(int, void*, size_t, off_t);
extern "C" ssize_t __wrap_pread(int source, void* buffer, size_t amount, off_t offset) {
	const auto count = __real_pread(source, buffer, amount, offset);
	const auto* path = std::getenv("SCAPE_TEST_DELIVERY_EDIT_DURING_READ");
	if (count <= 0 || offset != 0 || path == nullptr) return count;
	struct stat before {};
	if (fstat(source, &before) < 0) return -1;
	const auto writer = open(path, O_WRONLY | O_CLOEXEC | O_NOFOLLOW);
	if (writer < 0) return -1;
	const unsigned char replacement = 91;
	const timespec timestamps[] = {before.st_atim, before.st_mtim};
	const bool changed = pwrite(writer, &replacement, 1, 0) == 1 && futimens(writer, timestamps) == 0;
	if (close(writer) == 0 && changed) return count;
	errno = EIO;
	return -1;
}
`;
