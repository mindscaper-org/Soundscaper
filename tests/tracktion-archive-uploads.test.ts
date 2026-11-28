/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { createTracktionArchiveUploads } from '../desktop/tracktion-archive-uploads.ts';
import type { TracktionOpenedProject } from '../src/soundscaper/tracktion-project-contract.ts';
import { deferred } from './helpers/async-test-control.ts';

const edit: TracktionOpenedProject = { sessionId: 'test-edit', name: 'Test mix',
	project: { revision: 0, sampleRate: 48_000, nextOffset: null, tracks: [], canUndo: false, canRedo: false } };

test('a bounded sequential upload opens with the requested varispeed and releases its archive', async (t) => {
	const { root, archive } = await fixture(t);
	const owner = {};
	const { writeId, chunkSize } = await archive.begin(owner, 72_000_000, 1.25);
	await assert.rejects(archive.begin(owner, 6, 1), /already has/u);
	await assert.rejects(archive.write({}, writeId, 0, new Uint8Array(1)), /unknown/u);
	await assert.rejects(archive.write(owner, writeId, 1, new Uint8Array(1)), /out of sequence/u);
	await assert.rejects(archive.write(owner, writeId, 0, new Uint8Array(chunkSize + 1)), /too large/u);
	assert.deepEqual(await archive.write(owner, writeId, 0, Uint8Array.of(1, 2)), { nextOffset: 2 });
	assert.deepEqual(await archive.write(owner, writeId, 2, Uint8Array.of(3, 4)), { nextOffset: 4 });
	assert.deepEqual(await archive.finish(owner, writeId, async (source, rate, signal) => {
		assert.equal(rate, 1.25);
		assert.equal(source.size, 4);
		assert.deepEqual(await source.read({ offset: 1, length: 2, signal }), Uint8Array.of(2, 3));
		return edit;
	}), { result: edit, byteLength: 4 });
	assert.deepEqual(await readdir(root), []);
	await assert.rejects(archive.finish(owner, writeId, async () => edit), /unknown/u);
});

test('renderer retirement cancels an in-flight native open and removes its private file', async (t) => {
	const { root, archive } = await fixture(t);
	const owner = {};
	const { writeId } = await archive.begin(owner, 16, 1);
	await archive.write(owner, writeId, 0, Uint8Array.of(1));
	const opening = deferred<void>();
	const finished = archive.finish(owner, writeId, (_source, _rate, signal) => new Promise((_resolve, reject) => {
		signal.addEventListener('abort', () => reject(signal.reason), { once: true });
		opening.resolve(undefined);
	}));
	const rejected = assert.rejects(finished, { name: 'AbortError' });
	await opening.promise;
	await archive.revokeOwner(owner);
	await rejected;
	assert.deepEqual(await readdir(root), []);
	await assert.rejects(archive.begin(owner, 16, 1), /no longer current/u);
	const replacement = {};
	const next = await archive.begin(replacement, 3, 1);
	await assert.rejects(archive.write(replacement, next.writeId, 0, new Uint8Array(4)), /admitted maximum/u);
	assert.equal(await archive.abort(replacement, next.writeId), true);
	assert.deepEqual(await readdir(root), []);
});

async function fixture(t: TestContext) {
	const root = await mkdtemp(join(tmpdir(), 'tracktion-playback-test-'));
	const archive = createTracktionArchiveUploads<number, TracktionOpenedProject>(root, 'playback');
	t.after(async () => {
		try { await archive.dispose(); }
		finally { await rm(root, { force: true, recursive: true }); }
	});
	return { root, archive };
}
