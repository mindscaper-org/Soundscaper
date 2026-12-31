/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { fixtureSha256 as hash } from './helpers/fixture-sha256.ts';
import { rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { connectSoundscaperDesktopProjectLibraryRenderer, type SoundscaperDesktopProjectLibraryShadowStore } from '../src/soundscaper/desktop-project-library-renderer.ts';
import { validateSoundscaperDesktopCatalogSnapshot } from '../src/soundscaper/desktop-project-library-renderer-contract.ts';
import { createSoundscaperDesktopProjectStoreAdapter } from '../src/soundscaper/desktop-project-library-store-adapter.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { SOUNDSCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/soundscaper/editor-project-runtime-profile.ts';
import { createSoundscaperProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
import { soundscaperBridge } from './helpers/soundscaper-desktop-library-bridge.ts';
import { captureTestProperty } from './helpers/test-property-override.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';
import { allocateTestTempDirectory } from './helpers/test-temp-directory.ts';

test('Desktop List reuses exact summary fields while checking every fresh Main reply', async context => {
	const root = await allocateTestTempDirectory('soundscaper-renderer-catalog-');
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath: root, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-renderer-catalog' },
		onLeaseLost: () => undefined, testControl: null,
	}).catch(async (error: unknown) => { await rm(root, { recursive: true, force: true }); throw error; });
	const restoreSoundscaperProjectLibraryDesktop = captureTestProperty(globalThis, 'soundscaperProjectLibraryDesktop');
	const store = createSoundscaperProjectStore({ indexedDB: createInstrumentedIndexedDB(), preferOpfs: false,
		storageManager: { estimate: async () => ({ usage: 0, quota: 1024 ** 3 }),
			persisted: async () => true, persist: async () => true } as StorageManager,
	});
	context.after(async () => {
		restoreSoundscaperProjectLibraryDesktop();
		try { await store.close(); }
		finally { try { await main.close(); } finally { await rm(root, { recursive: true, force: true }); } }
	});
	using database = new DatabaseSync(createSoundscaperDesktopProjectLibraryPaths(root).databasePath);
	const project = createSoundscaperProject({ id: 'template', title: 'Template' });
	const count = 512;
	const writeRevision = database.prepare(`INSERT INTO project_revisions
		(project_id, project_revision, project_sha256, entry_id, relative_file, byte_length, document_json, published_at_ms)
		VALUES (?, 0, ?, ?, ?, ?, ?, ?)`);
	database.exec('BEGIN IMMEDIATE');
	const projects = createFixtureArray(count, (index) => {
		const projectId = `project-${index}`;
		const id = `catalog-entry-${index}`;
		const name = `Field recording ${index} ${'é'.repeat(380)}`;
		const updatedAtMs = 1_700_000_000_000 + index;
		const document = JSON.stringify({ ...project, id: projectId, title: name });
		const sha256 = hash(document);
		const metadataFile = `${id}/0-${sha256}.json`;
		const byteLength = Buffer.byteLength(document);
		writeRevision.run(projectId, sha256, id, metadataFile, byteLength, document, updatedAtMs);
		return { id, projectId, name, metadataFile, preferredProduct: 'soundscaper', updatedAtMs,
			schemaFamily: 'soundscaper', schemaVersion: 1, projectRevision: 0, byteLength, sha256 };
	});
	const json = JSON.stringify({ schemaVersion: 1, revision: 1, projects, media: [] });
	database.prepare('UPDATE library_metadata SET revision = 1, json = ?, digest = ? WHERE singleton = 1').run(json, hash(json));
	database.exec('COMMIT');
	const session = main.openSession(handshake);
	type Snapshot = Awaited<ReturnType<typeof session.listProjects>>;
	let transform: ((snapshot: Snapshot) => unknown) | undefined;
	Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', { configurable: true, enumerable: true, value: Object.freeze({ v1: Object.freeze({
		...soundscaperBridge(main, session, handshake, {}),
		async listProjects() {
			const snapshot = structuredClone(await session.listProjects());
			return transform ? transform(snapshot) : snapshot;
		},
	}) }) });
	await store.ready();
	const renderer = await connectSoundscaperDesktopProjectLibraryRenderer(PROFILE,
		{ store: store as SoundscaperDesktopProjectLibraryShadowStore });
	assert.ok(renderer);
	const first = await renderer.listProjects();
	assert.equal(first.length, count);
	assert.equal(first[0]?.id, projects.at(-1)?.projectId);
	const fresh = createSoundscaperProject({ id: 'new-desktop-field-session', title: 'Field recording 🎵' });
	let timestamps = 0;
	let encodedTitles = 0;
	const titleValues = new Set(projects.map(({ name }) => name));
	const iso = Date.prototype.toISOString;
	const dates = context.mock.method(Date.prototype, 'toISOString', function (this: Date) {
		timestamps++;
		return iso.call(this);
	});
	const encode = TextEncoder.prototype.encode;
	const strings = context.mock.method(TextEncoder.prototype, 'encode', function (this: TextEncoder, value?: string) {
		if (value !== undefined && titleValues.has(value)) encodedTitles++;
		return encode.call(this, value);
	});
	try {
		for (let repeat = 0; repeat < 4; repeat++) assert.deepEqual(await renderer.listProjects(), first);
		for (let repeat = 0; repeat < 2; repeat++) assert.equal(await renderer.readProject(fresh.id), null);
	}
	finally { dates.mock.restore(); strings.mock.restore(); }
	assert.deepEqual({ timestamps, encodedTitles }, { timestamps: 0, encodedTitles: 0 });
	const alterRow = (change: object) => (snapshot: Snapshot) => ({ ...snapshot,
		projects: [{ ...snapshot.projects[0], ...change }, ...snapshot.projects.slice(1)] });
	transform = alterRow({ title: 'Live changed title' });
	assert.equal((await renderer.listProjects())[0]?.title, 'Live changed title');
	transform = alterRow({ unsupported: true });
	await assert.rejects(renderer.listProjects(), /missing or unsupported fields/u);
	transform = alterRow({ updatedAt: '2024-02-31T12:00:00.000Z' });
	await assert.rejects(renderer.listProjects(), /Timestamp is invalid/u);
	const forged = Object.freeze({ metadataRevision: 1,
		projects: Object.freeze([Object.freeze({ ...first[0], updatedAt: '2024-02-31T12:00:00.000Z' })]) });
	assert.throws(() => validateSoundscaperDesktopCatalogSnapshot(forged, forged), /Timestamp is invalid/u);
	transform = alterRow({ id: first[1]?.id });
	await assert.rejects(renderer.listProjects(), /duplicate project identities/u);
	await assert.rejects(renderer.readProject(fresh.id), /duplicate project identities/u);
	transform = undefined;
	const beforeInsertion = await renderer.listProjects();
	assert.deepEqual(beforeInsertion, first);
	const coldRenderer = await connectSoundscaperDesktopProjectLibraryRenderer(PROFILE,
		{ store: store as SoundscaperDesktopProjectLibraryShadowStore });
	assert.ok(coldRenderer);
	const adapter = createSoundscaperDesktopProjectStoreAdapter(PROFILE, { localStore: store, desktopProjectLibrary: coldRenderer });
	let creationTitleEncodes = 0;
	const creation = context.mock.method(TextEncoder.prototype, 'encode', function (this: TextEncoder, value?: string) {
		if (value !== undefined && titleValues.has(value) && new Error().stack?.includes('at projectSummary')) creationTitleEncodes++;
		return encode.call(this, value);
	});
	try {
		assert.deepEqual(await adapter.createProjectIfAbsent(fresh), fresh);
		assert.equal(creationTitleEncodes, count, 'a cold create shares one summary admission across the absence and publication checks');
		const shifted = await renderer.listProjects();
		assert.deepEqual(shifted.map(({ id }) => id), [fresh.id, ...beforeInsertion.map(({ id }) => id)]);
		assert.equal(creationTitleEncodes, count, 'reordering the catalog does not re-encode unchanged titles');
		for (const [index, original] of beforeInsertion.entries()) assert.strictEqual(shifted[index + 1], original);
	}
	finally { creation.mock.restore(); }
	assert.equal((await session.readProjectBundle(fresh.id))?.document, JSON.stringify(fresh));
	assert.equal(await adapter.createProjectIfAbsent(fresh), null);
});
