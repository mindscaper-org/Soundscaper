/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createSoundscaperDesktopProjectLibraryHandshake } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import {
	connectSoundscaperDesktopProjectLibraryRenderer, type SoundscaperDesktopProjectLibraryShadowStore,
} from '../src/soundscaper/desktop-project-library-renderer.ts';
import { createSoundscaperDesktopProjectStoreAdapter } from '../src/soundscaper/desktop-project-library-store-adapter.ts';
import { SOUNDSCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/soundscaper/editor-project-runtime-profile.ts';
import { createSoundscaperProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
import { soundscaperBridge } from './helpers/soundscaper-desktop-library-bridge.ts';

test('desktop duplication keeps its inspected source and publication owner', async context => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-desktop-duplicate-owner-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({ appDataPath: root, handshake,
		owner: { product: 'soundscaper', processId: process.pid, instanceId: 'duplicate-owner-test' },
		onLeaseLost: () => undefined, testControl: null });
	const session = main.openSession(handshake);
	const prior = Object.getOwnPropertyDescriptor(globalThis, 'soundscaperProjectLibraryDesktop');
	let onEstimate: (() => Promise<void> | void) | undefined;
	let onNextCatalogReply: (() => void) | undefined;
	let duplicateRequests = 0;
	const store = createSoundscaperProjectStore({ indexedDB: createInstrumentedIndexedDB(), preferOpfs: false,
		storageManager: { async estimate() {
			const trigger = onEstimate;
			onEstimate = undefined;
			await trigger?.();
			return { usage: 0, quota: 1024 ** 3 };
		}, persisted: async () => true, persist: async () => true } as unknown as StorageManager,
	});
	try {
		const bridge = Object.freeze({ ...soundscaperBridge(main, session, handshake, {}),
			async listProjects() {
				const catalog = await session.listProjects();
				const notify = onNextCatalogReply;
				onNextCatalogReply = undefined;
				notify?.();
				return catalog;
			},
			duplicateProject(request: unknown) { duplicateRequests += 1; return session.duplicateProject(request); },
		});
		Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', {
			configurable: true, enumerable: true, value: Object.freeze({ v1: bridge }),
		});
		await store.ready();
		const renderer = await connectSoundscaperDesktopProjectLibraryRenderer(PROFILE,
			{ store: store as unknown as SoundscaperDesktopProjectLibraryShadowStore });
		assert.ok(renderer);
		const adapter = createSoundscaperDesktopProjectStoreAdapter(PROFILE, { localStore: store, desktopProjectLibrary: renderer });
		const original = createSoundscaperProject({ id: 'duplicate-origin', title: 'Initial version' });
		assert.deepEqual(await adapter.createScapeProjectIfAbsent(original), original);

		await context.test('a renderer refresh during preflight cannot substitute another source generation', async () => {
			const edited = { ...original, revision: 1, title: 'Different authored version',
				metadata: { ...original.metadata, comments: 'Another editing generation' } };
			onEstimate = async () => {
				const before = await session.readProjectBundle(original.id);
				assert.ok(before);
				const publicationId = 'c4'.repeat(24);
				await session.beginPublication({ publicationId, expectedMetadataRevision: before.metadataRevision,
					expectedProject: { projectRevision: before.project.projectRevision, projectSha256: before.project.sha256 },
					project: edited, bodies: [] });
				await session.finishPublication({ publicationId });
				assert.deepEqual(await renderer.readProject(original.id), edited);
			};
			await assert.rejects(adapter.duplicateProject(original.id, { id: 'superseded-copy', title: 'Expected copy' }), /duplication source changed/u);
			assert.equal(duplicateRequests, 0);
			assert.equal(await session.readProjectBundle('superseded-copy'), null);
		});

		for (const cancel of ['signal', 'workspace'] as const) {
			await context.test(`desktop duplication checks its ${cancel} after the native catalog read`, async () => {
				const controller = new AbortController();
				const reason = new Error('Duplicate command was superseded');
				let active = true;
				onEstimate = () => {
					onNextCatalogReply = () => {
						if (cancel === 'signal') controller.abort(reason);
						else active = false;
					};
				};
				const id = `${cancel}-cancelled-copy`;
				const calls = duplicateRequests;
				await assert.rejects(adapter.duplicateProject(original.id, { id, title: 'Cancelled copy', signal: controller.signal,
					assertCurrent: () => { if (!active) throw reason; } }), error => error === reason);
				assert.equal(duplicateRequests, calls);
				assert.equal(await session.readProjectBundle(id), null);
			});
		}

		await context.test('fits a generated duplicate title without changing an authored title', async () => {
			const title = '🎵'.repeat(256);
			const source = createSoundscaperProject({ id: 'full-title-duplicate-origin', title });
			assert.deepEqual(await adapter.createScapeProjectIfAbsent(source), source);
			const copy = await adapter.duplicateProject(source.id, { id: 'generated-duplicate-copy' });
			assert.equal(copy.title, `${'🎵'.repeat(254)} copy`);
			assert.equal((await session.readProjectBundle(String(copy.id)))?.project.name, copy.title);
			const authored = await adapter.duplicateProject(source.id, { id: 'authored-duplicate-copy', title: 'New mix' });
			assert.equal(authored.title, 'New mix');
			await assert.rejects(adapter.duplicateProject(source.id, { id: 'overflow-duplicate-copy', title: `${title} authored` }),
				/duplicate title is invalid/u);
			assert.equal(await session.readProjectBundle('overflow-duplicate-copy'), null);
			assert.deepEqual(await adapter.loadProject(source.id), source);
		});
	} finally {
		if (prior) Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', prior);
		else Reflect.deleteProperty(globalThis, 'soundscaperProjectLibraryDesktop');
		await store.close();
		await session.close();
		await main.close();
		await rm(root, { force: true, recursive: true });
	}
});
