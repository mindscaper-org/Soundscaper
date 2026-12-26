/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import filesystem from 'node:fs/promises';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
	SoundscaperDesktopProjectLibraryFileRangeReader,
	verifySoundscaperDesktopProjectLibraryFile,
} from '../desktop/soundscaper-project-library-immutable-files.ts';
import { deferred } from './helpers/async-test-control.ts';

test('Soundscaper library range reads authenticate each immutable file identity once', async (context) => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-library-ranges-'));
	context.after(() => rm(root, { recursive: true, force: true }));
	await mkdir(join(root, 'media'));
	const path = join(root, 'media', 'body.scaf');
	const displaced = join(root, 'media', 'displaced.scaf');
	const bytes = Uint8Array.of(1, 2, 3, 4, 5, 6);
	const sha256 = createHash('sha256').update(bytes).digest('hex');
	await writeFile(path, bytes);
	let authentications = 0;
	const reader = new SoundscaperDesktopProjectLibraryFileRangeReader(async (...args) => {
		authentications += 1;
		return verifySoundscaperDesktopProjectLibraryFile(...args);
	});

	assert.deepEqual(await reader.read(root, 'media/body.scaf', bytes.byteLength, sha256, 0, 3), bytes.slice(0, 3));
	assert.deepEqual(await reader.read(root, 'media/body.scaf', bytes.byteLength, sha256, 3, 3), bytes.slice(3));
	assert.equal(authentications, 1);

	await rename(path, displaced);
	await writeFile(path, Uint8Array.of(6, 5, 4, 3, 2, 1));
	await assert.rejects(
		reader.read(root, 'media/body.scaf', bytes.byteLength, sha256, 0, 3),
		/SHA-256 snapshot verification/iu,
	);
	assert.equal(authentications, 2);
});

test('warm immutable reads inspect the path once and reject replacements before reading', async (context) => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-warm-ranges-'));
	context.after(() => rm(root, { recursive: true, force: true }));
	const relativeFile = 'body.scaf';
	const path = join(root, relativeFile);
	const bytes = Uint8Array.of(1, 2, 3, 4);
	const sha256 = createHash('sha256').update(bytes).digest('hex');
	await writeFile(path, bytes);
	const reader = new SoundscaperDesktopProjectLibraryFileRangeReader();
	await reader.read(root, relativeFile, bytes.length, sha256, 0, 2);

	const originalLstat = filesystem.lstat;
	let inspected = 0;
	let replace = false;
	const stat = context.mock.method(filesystem, 'lstat', async (name: Parameters<typeof originalLstat>[0]) => {
		const result = await originalLstat(name);
		if (name === path) {
			inspected++;
			if (replace) {
				replace = false;
				await rename(path, join(root, 'displaced.scaf'));
				await writeFile(path, Uint8Array.of(4, 3, 2, 1));
			}
		}
		return result;
	});
	syncBuiltinESMExports();
	context.after(() => {
		stat.mock.restore();
		syncBuiltinESMExports();
	});

	assert.deepEqual(await reader.read(root, relativeFile, bytes.length, sha256, 2, 2), bytes.slice(2));
	assert.equal(inspected, 1);
	replace = true;
	await assert.rejects(reader.read(root, relativeFile, bytes.length, sha256, 0, 2), /identity changed before bounded read/u);
});

test('cold immutable ranges reuse the first path observation for hashing and still check the opened file', async context => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-cold-ranges-'));
	context.after(() => rm(root, { recursive: true, force: true }));
	const files = Array.from({ length: 16 }, (_, index) => {
		const relativeFile = `body-${String(index)}.scaf`;
		const bytes = new Uint8Array(256 * 1024).fill(index + 1);
		bytes[0] = 100 + index;
		bytes[bytes.length - 1] = 200 + index;
		const sha256 = createHash('sha256').update(bytes).digest('hex');
		return { relativeFile, bytes, sha256 };
	});
	const paths = new Set(files.map(({ relativeFile }) => join(root, relativeFile)));
	for (const { relativeFile, bytes } of files) await writeFile(join(root, relativeFile), bytes);
	const switchedFile = 'switched.scaf';
	const switchedPath = join(root, switchedFile);
	const original = files[0]!;
	await writeFile(switchedPath, original.bytes);
	const originalLstat = filesystem.lstat;
	let inspected = 0;
	let switchBeforeOpen = true;
	const stat = context.mock.method(filesystem, 'lstat', async (name: Parameters<typeof originalLstat>[0]) => {
		const result = await originalLstat(name);
		if (typeof name === 'string' && paths.has(name)) inspected++;
		if (name === switchedPath && switchBeforeOpen) {
			switchBeforeOpen = false;
			await rename(switchedPath, join(root, 'displaced.scaf'));
			await writeFile(switchedPath, original.bytes);
		}
		return result;
	});
	syncBuiltinESMExports();
	try {
		const reader = new SoundscaperDesktopProjectLibraryFileRangeReader();
		for (const { relativeFile, bytes, sha256 } of files) {
			const end = bytes.length - 8;
			assert.deepEqual(await reader.read(root, relativeFile, bytes.length, sha256, end, 8), bytes.slice(end));
		}
		assert.equal(inspected, 2 * files.length, 'cold ranges observe the path before and after authentication');
		inspected = 0;
		for (const { relativeFile, bytes, sha256 } of files) {
			assert.deepEqual(await reader.read(root, relativeFile, bytes.length, sha256, 0, 8), bytes.slice(0, 8));
		}
		assert.equal(inspected, files.length, 'warm ranges still check the path once');
		await assert.rejects(reader.read(root, switchedFile, original.bytes.length, original.sha256, 0, 8),
			/failed SHA-256 snapshot verification/u);
		assert.deepEqual(await reader.read(root, switchedFile, original.bytes.length, original.sha256, 0, 8),
			original.bytes.slice(0, 8));
	} finally {
		stat.mock.restore();
		syncBuiltinESMExports();
	}
});

for (const mode of ['shared signal', 'separate signals', 'one cancelled reader'] as const) test(`parallel immutable ranges share authentication with ${mode}`, { timeout: 5_000 }, async (context) => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-parallel-ranges-'));
	context.after(() => rm(root, { recursive: true, force: true }));
	await mkdir(join(root, 'media'));
	const relativeFile = 'media/body.scaf';
	const path = join(root, relativeFile);
	const bytes = Uint8Array.of(1, 2, 3, 4, 5, 6);
	const sha256 = createHash('sha256').update(bytes).digest('hex');
	await writeFile(path, bytes);

	const firstAuthentication = deferred<void>();
	const secondInspection = deferred<void>();
	const digestPermission = deferred<void>();
	const originalLstat = filesystem.lstat;
	let inspected = 0;
	const stat = context.mock.method(filesystem, 'lstat', async (name: Parameters<typeof originalLstat>[0]) => {
		const result = await originalLstat(name);
		if (name === path && ++inspected === 2) setImmediate(() => { secondInspection.resolve(); });
		return result;
	});
	syncBuiltinESMExports();
	context.after(() => {
		digestPermission.resolve();
		stat.mock.restore();
		syncBuiltinESMExports();
	});
	let authentications = 0;
	const reader = new SoundscaperDesktopProjectLibraryFileRangeReader(async (...args) => {
		authentications += 1;
		firstAuthentication.resolve();
		await digestPermission.promise;
		return verifySoundscaperDesktopProjectLibraryFile(...args);
	});
	const firstCaller = new AbortController();
	const secondSignal = mode === 'shared signal' ? firstCaller.signal : new AbortController().signal;
	const reason = new Error('First range was cancelled.');
	const first = reader.read(root, relativeFile, bytes.length, sha256, 0, 3, firstCaller.signal);
	await firstAuthentication.promise;
	const second = reader.read(root, relativeFile, bytes.length, sha256, 3, 3, secondSignal);
	const firstResult = mode === 'one cancelled reader' ? assert.rejects(first, error => error === reason) : first;
	const ranges = Promise.all([firstResult, second]);
	await secondInspection.promise;
	if (mode === 'one cancelled reader') {
		firstCaller.abort(reason);
		await firstResult;
	}
	digestPermission.resolve();

	assert.deepEqual(await ranges, [mode === 'one cancelled reader' ? undefined : bytes.slice(0, 3), bytes.slice(3)]);
	assert.equal(authentications, 1);
});

test('cancelling the last immutable range releases authentication for a new reader', { timeout: 5_000 }, async context => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-cancelled-range-'));
	const relativeFile = 'body.scaf';
	const bytes = Uint8Array.of(1, 2, 3, 4, 5, 6);
	const sha256 = createHash('sha256').update(bytes).digest('hex');
	const firstAuthentication = deferred<AbortSignal | undefined>();
	const release = deferred<void>();
	const abandoned = deferred<void>();
	context.after(async () => { release.resolve(); await rm(root, { recursive: true, force: true }); });
	await writeFile(join(root, relativeFile), bytes);
	let authentications = 0;
	const reader = new SoundscaperDesktopProjectLibraryFileRangeReader(async (...args) => {
		if (++authentications === 1) {
			firstAuthentication.resolve(args[3]);
			await release.promise;
			try { args[3]?.throwIfAborted(); }
			finally { abandoned.resolve(); }
		}
		return verifySoundscaperDesktopProjectLibraryFile(...args);
	});

	const caller = new AbortController();
	const reason = new Error('The caller released the range.');
	const cancelled = assert.rejects(reader.read(root, relativeFile, bytes.length, sha256, 0, 3, caller.signal),
		error => error === reason);
	const authenticationSignal = await firstAuthentication.promise;
	caller.abort(reason);
	await cancelled;
	assert.equal(authenticationSignal?.reason, reason);
	assert.deepEqual(await reader.read(root, relativeFile, bytes.length, sha256, 3, 3), bytes.slice(3));
	release.resolve();
	await abandoned.promise;
	assert.deepEqual(await reader.read(root, relativeFile, bytes.length, sha256, 0, 3), bytes.slice(0, 3));
	assert.equal(authentications, 2);
});

test('a late read of the replaced file cannot evict newer authenticated evidence', { timeout: 5_000 }, async context => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-replaced-ranges-'));
	const relativeFile = 'body.scaf';
	const path = join(root, relativeFile);
	const original = Uint8Array.of(1, 2, 3, 4, 5, 6);
	const replacement = Uint8Array.of(6, 5, 4, 3, 2, 1);
	const originalSha256 = createHash('sha256').update(original).digest('hex');
	const replacementSha256 = createHash('sha256').update(replacement).digest('hex');
	const checked = deferred<void>();
	const release = deferred<void>();
	context.after(async () => { release.resolve(); await rm(root, { recursive: true, force: true }); });
	await writeFile(path, original);
	let verifications = 0;
	const reader = new SoundscaperDesktopProjectLibraryFileRangeReader(async (...args) => {
		verifications += 1;
		const snapshot = await verifySoundscaperDesktopProjectLibraryFile(...args);
		if (snapshot.sha256 === originalSha256) { checked.resolve(); await release.promise; }
		return snapshot;
	});
	const displaced = assert.rejects(reader.read(root, relativeFile, original.byteLength, originalSha256, 0, 3),
		/identity changed before bounded read/u);
	try {
		await checked.promise;
		await rename(path, join(root, 'displaced.scaf'));
		await writeFile(path, replacement, { flag: 'wx' });
		assert.deepEqual(await reader.read(root, relativeFile, replacement.byteLength, replacementSha256, 0, 3), replacement.slice(0, 3));
		release.resolve();
		await displaced;
		assert.deepEqual(await reader.read(root, relativeFile, replacement.byteLength, replacementSha256, 3, 3), replacement.slice(3));
		assert.equal(verifications, 2);
	} finally { release.resolve(); }
});
