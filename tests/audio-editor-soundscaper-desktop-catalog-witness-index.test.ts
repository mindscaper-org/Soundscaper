/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createSoundscaperDesktopProjectLibraryHandshake } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { serializeScapeProjectDocument } from '../src/common/editor/scape-project-document.ts';
import { connectSoundscaperDesktopProjectLibraryRenderer, type SoundscaperDesktopProjectLibraryShadowStore } from
	'../src/soundscaper/desktop-project-library-renderer.ts';
import { validateSoundscaperDesktopCatalogSnapshot, type SoundscaperDesktopCatalogSnapshot } from
	'../src/soundscaper/desktop-project-library-renderer-contract.ts';
import { SoundscaperDesktopWitnessLedger } from '../src/soundscaper/desktop-project-library-renderer-lifecycle.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import type { SoundscaperProject } from '../src/soundscaper/editor-project-validation.ts';
import { SOUNDSCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/soundscaper/editor-project-runtime-profile.ts';
import { createSoundscaperProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
import { soundscaperBridge } from './helpers/soundscaper-desktop-library-bridge.ts';

void test('desktop Project List uses only the catalog rows needed for renderer save witnesses', async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-catalog-witnesses-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'catalog-witnesses' },
		onLeaseLost: () => undefined, testControl: null,
	}).catch(async (error: unknown) => {
		await rm(appDataPath, { recursive: true, force: true });
		throw error;
	});
	const session = main.openSession(handshake);
	const competingSession = main.openSession(handshake);
	context.after(async () => {
		try { await Promise.all([session.close(), competingSession.close()]); } finally {
			try { await main.close(); } finally { await rm(appDataPath, { recursive: true, force: true }); }
		}
	});
	const previous = Object.getOwnPropertyDescriptor(globalThis, 'soundscaperProjectLibraryDesktop');
	context.after(() => {
		if (previous) Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', previous);
		else Reflect.deleteProperty(globalThis, 'soundscaperProjectLibraryDesktop');
	});
	Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', {
		configurable: true, enumerable: true, value: Object.freeze({ v1: soundscaperBridge(main, session, handshake, {}) }),
	});
	const store = createSoundscaperProjectStore({ indexedDB: createInstrumentedIndexedDB(), preferOpfs: false,
		storageManager: { estimate: async () => ({ usage: 0, quota: 1024 ** 3 }),
			persisted: async () => true, persist: async () => true } as unknown as StorageManager,
	});
	context.after(async () => { await store.close(); });
	await store.ready();
	const renderer = await connectSoundscaperDesktopProjectLibraryRenderer(PROFILE,
		{ store: store as unknown as SoundscaperDesktopProjectLibraryShadowStore });
	assert.ok(renderer);

	const limitTitles = ['a'.repeat(1_024), `${'€'.repeat(341)}x`, '🎵'.repeat(256)];
	const projects = Array.from({ length: 96 }, (_, index) => createSoundscaperProject({
		id: `witness-project-${index}`, title: limitTitles[index] ?? (index === limitTitles.length ? '€'.repeat(341) : `Catalog 音 🎵 ${index}`),
		now: new Date(1_800_000_000_000 + 1_000 * index).toISOString(),
	}));
	let metadataRevision = 0;
	for (const project of projects) metadataRevision = (await publishNative(project, metadataRevision)).metadataRevision;
	const newest = projects.at(-1)!;
	const oldest = projects[0]!;
	const oldestBefore = await session.readProjectBundle(oldest.id);
	assert.ok(oldestBefore);
	const originalNativeList = await session.listProjects();
	assert.equal(originalNativeList.projects[0]?.id, newest.id);
	assert.equal(originalNativeList.projects.length, projects.length);

	const observedRows: number[] = [];
	const observe = SoundscaperDesktopWitnessLedger.prototype.observeCatalog;
	context.mock.method(SoundscaperDesktopWitnessLedger.prototype, 'observeCatalog', function (
		this: SoundscaperDesktopWitnessLedger, snapshot: Readonly<SoundscaperDesktopCatalogSnapshot>,
	) {
		let reads = 0;
		const tracedRows = new Proxy(snapshot.projects, {
			get(target, key, receiver) {
				if (typeof key === 'string' && /^\d+$/u.test(key)) reads += 1;
				return Reflect.get(target, key, receiver) as unknown;
			},
		});
		observe.call(this, { ...snapshot, projects: tracedRows });
		observedRows.push(reads);
	});
	const encoding = context.mock.method(TextEncoder.prototype, 'encode');
	try {
		assert.deepEqual(await renderer.listProjects(), originalNativeList.projects);
		assert.deepEqual(await renderer.listProjects(), originalNativeList.projects);
	} finally { encoding.mock.restore(); }
	assert.deepEqual(await renderer.readProject(newest.id), newest);
	assert.deepEqual(await renderer.listProjects(), originalNativeList.projects);

	const absent = createSoundscaperProject({ id: 'witness-absent-project' });
	assert.equal(await renderer.readProject(absent.id), null);
	assert.deepEqual(await renderer.publishProject({ project: absent }), absent);
	const latestNative = await session.readProjectBundle(newest.id);
	assert.ok(latestNative);
	const competing = { ...newest, revision: 1, title: 'Updated by a competing session' };
	await publishNative(competing, latestNative.metadataRevision, {
		projectRevision: latestNative.project.projectRevision, projectSha256: latestNative.project.sha256,
	}, competingSession);
	assert.deepEqual(await renderer.listProjects(), (await session.listProjects()).projects);
	await assert.rejects(renderer.publishProject({ project: { ...newest, revision: 1, title: 'Stale edit' } }), /load witness is required/u);
	assert.deepEqual(await renderer.readProject(newest.id), competing);
	const saved = { ...competing, revision: 2, title: 'Saved from the fresh renderer witness' };
	assert.deepEqual(await renderer.publishProject({ project: saved }), saved);
	const final = await session.readProjectBundle(saved.id);
	const independent = await session.readProjectBundle(oldest.id);
	assert.ok(final && independent);
	assert.equal(final.document, serializeScapeProjectDocument(saved));
	assert.equal(independent.document, oldestBefore.document);
	assert.deepEqual(observedRows.slice(0, 3), [0, 0, 1]);
	const shortTitles = new Set(projects.slice(limitTitles.length).map(({ title }) => title));
	assert.equal(encoding.mock.calls.filter(({ arguments: [title] }) => typeof title === 'string' && shortTitles.has(title)).length, 0);
	assert.equal(encoding.mock.calls.filter(({ arguments: [title] }) => typeof title === 'string' && limitTitles.includes(title)).length,
		limitTitles.length, 'the absence check reuses the already admitted maximum-length summaries');
	const catalogTitle = (title: string) => validateSoundscaperDesktopCatalogSnapshot({
		...originalNativeList, projects: [{ ...originalNativeList.projects[0], title }],
	}).projects[0]?.title;
	const unpaired = '\ud800'.repeat(341);
	assert.equal(catalogTitle(unpaired), unpaired);
	for (const title of ['a'.repeat(1_025), '€'.repeat(342), '🎵'.repeat(257), `${unpaired}\ud800`, '  ']) {
		assert.throws(() => catalogTitle(title), /project title is invalid/u);
	}

	async function publishNative(
		project: SoundscaperProject, expectedMetadataRevision: number,
		expectedProject: Readonly<{ projectRevision: number; projectSha256: string }> | null = null,
		connection = session,
	) {
		const publicationId = randomBytes(24).toString('hex');
		await connection.beginPublication({ publicationId, expectedMetadataRevision, expectedProject, project, bodies: [] });
		return await connection.finishPublication({ publicationId });
	}
});
