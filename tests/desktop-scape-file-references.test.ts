/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ReadCapabilityStore } from '../desktop/file-capabilities.js';
import { registerRememberedScapeRead } from '../desktop/read-selection-service.js';
import { ScapeFileReferences } from '../desktop/scape-file-references.ts';

test('recent Scape files survive restart, replacement saves and clearing recents preserves links', async t => {
	const root = await mkdtemp(join(tmpdir(), 'scape-file-references-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	const registryPath = join(root, 'refs.json');
	const path = join(root, 'Child.sscape');
	await writeFile(path, 'first edition');
	const canonical = await realpath(path);
	const registry = new ScapeFileReferences(registryPath);
	const id = await registry.remember(path, false);
	assert.deepEqual(await registry.recent(), []);
	assert.equal(await registry.remember(path, true), id);
	assert.deepEqual(await registry.recent(), [{ id, title: 'Child.sscape' }]);

	const restarted = new ScapeFileReferences(registryPath);
	assert.deepEqual(await restarted.recent(), [{ id, title: 'Child.sscape' }]);
	const original = await restarted.resolve(id);
	assert.equal(original?.path, canonical);
	await writeFile(join(root, 'replacement'), 'second edition');
	await rename(join(root, 'replacement'), path);
	assert.notEqual((await restarted.resolve(id))?.version, original?.version);
	await restarted.clearRecent();
	assert.deepEqual(await restarted.recent(), []);
	assert.equal((await restarted.resolve(id))?.path, canonical);
	await rm(path);
	assert.equal(await restarted.resolve(id), null);
});

test('a remembered desktop read pins the selected file and refuses a replacement race', async t => {
	const root = await mkdtemp(join(tmpdir(), 'scape-reference-read-'));
	const store = new ReadCapabilityStore();
	t.after(async () => {
		await store.dispose();
		await rm(root, { recursive: true, force: true });
	});
	const file = join(root, 'Child.sscape');
	await writeFile(file, 'saved project');
	const references = new ScapeFileReferences(join(root, 'refs.json'));
	const id = await references.remember(file, false);
	const initial = await references.resolve(id);
	assert.ok(initial);
	const owner = {};
	const opened = await registerRememberedScapeRead(store, initial, { owner, originalFiles: undefined });
	assert.equal(opened.name, 'Child.sscape');
	assert.equal(opened.size, 13);
	assert.equal(await store.resolveOriginalFileGrant(opened.id, { owner: {} }), null);
	await store.release(opened.id, { owner });

	await writeFile(join(root, 'new'), 'different project');
	await rename(join(root, 'new'), file);
	await assert.rejects(registerRememberedScapeRead(store, initial, { owner, originalFiles: undefined }), { name: 'AbortError' });
});
