/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createSoundscaperDesktopProjectLibraryHandshake } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { ProjectDuplicationIndeterminateError } from '../src/common/editor/storage/project-duplication.ts';
import {
	connectSoundscaperDesktopProjectLibraryRenderer, type SoundscaperDesktopProjectLibraryShadowStore,
} from '../src/soundscaper/desktop-project-library-renderer.ts';
import { createSoundscaperDesktopProjectStoreAdapter } from '../src/soundscaper/desktop-project-library-store-adapter.ts';
import { createSoundscaperProjectRecoveryActions } from '../src/soundscaper/editor-project-recovery-service.ts';
import { SOUNDSCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/soundscaper/editor-project-runtime-profile.ts';
import { createSoundscaperProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
import { soundscaperBridge, type ReplyFaults } from './helpers/soundscaper-desktop-library-bridge.ts';

void test('desktop recovery verifies publication against the live native authority', async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-recovery-publication-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const database = createInstrumentedIndexedDB();
	const store = createSoundscaperProjectStore({ indexedDB: database, preferOpfs: false,
		storageManager: { estimate: async () => ({ usage: 0, quota: 1024 ** 3 }),
			persisted: async () => true, persist: async () => true } as unknown as StorageManager,
	});
	let main: SoundscaperDesktopProjectLibraryMain | undefined;
	let session: ReturnType<SoundscaperDesktopProjectLibraryMain['openSession']> | undefined;
	const libraryBefore = Object.getOwnPropertyDescriptor(globalThis, 'soundscaperProjectLibraryDesktop');
	const recoveryBefore = Object.getOwnPropertyDescriptor(globalThis, 'soundscaperProjectRecoveryDesktop');
	try {
		const native = await SoundscaperDesktopProjectLibraryMain.start({ appDataPath, handshake,
			owner: { product: 'soundscaper', processId: process.pid, instanceId: 'recovery-publication' },
			onLeaseLost: () => undefined, testControl: null,
		});
		main = native;
		const connection = native.openSession(handshake);
		session = connection;
		const faults: ReplyFaults = {};
		Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', {
			configurable: true, enumerable: true, value: Object.freeze({ v1: soundscaperBridge(native, connection, handshake, faults) }),
		});
		Object.defineProperty(globalThis, 'soundscaperProjectRecoveryDesktop', {
			configurable: true, enumerable: true, value: Object.freeze({
				listProjectRecoverySummaries: async () => native.listProjectRecoverySummaries(),
				readProjectRecoveryCandidates: async (projectId: string) => native.readProjectRecoveryCandidates(projectId),
			}),
		});
		await store.ready();
		const renderer = await connectSoundscaperDesktopProjectLibraryRenderer(PROFILE,
			{ store: store as unknown as SoundscaperDesktopProjectLibraryShadowStore });
		assert.ok(renderer);
		const adapter = createSoundscaperDesktopProjectStoreAdapter(PROFILE, { localStore: store, desktopProjectLibrary: renderer });
		const original = createSoundscaperProject({ id: 'recovery-publication-origin', title: 'Field recording' });
		assert.deepEqual(await adapter.createProjectIfAbsent(original), original);
		const recovery = createSoundscaperProjectRecoveryActions(adapter);

		await context.test('an exact shadow cannot attest to a copy already deleted from main', async () => {
			const inspection = await recovery.inspect(original.id);
			let copyId: string | undefined;
			faults.finishPublication = { when: 'after', async interleave() {
				copyId = (await connection.listProjects()).projects.find(({ id }) => id !== original.id)?.id;
				assert.ok(copyId);
				const bundle = await connection.readProjectBundle(copyId);
				assert.ok(bundle);
				const snapshot: unknown = JSON.parse(bundle.document);
				assert.ok(validateSoundscaperProject(snapshot));
				assert.deepEqual(await store.createProjectIfAbsent(snapshot), snapshot);
				await connection.deleteProject({ projectId: copyId, expectedMetadataRevision: bundle.metadataRevision,
					expectedProject: { projectRevision: bundle.project.projectRevision, projectSha256: bundle.project.sha256 } });
			} };
			await assert.rejects(recovery.recover(inspection, 0), ProjectDuplicationIndeterminateError);
			assert.ok(copyId);
			assert.equal(await connection.readProjectBundle(copyId), null);
			assert.equal(await adapter.loadProject(copyId), null);
			assert.equal((await store.loadProject(copyId))?.id, copyId);
			await assert.rejects(recovery.recover(inspection, 0), /cannot yet be verified/u);
			assert.deepEqual((await connection.listProjects()).projects.map(({ id }) => id), [original.id]);
		});

		await context.test('an exact native copy is accepted when only shadow reconciliation fails', async () => {
			const inspection = await recovery.inspect(original.id);
			database.failNextPutForStore('projects');
			const { project: copy } = await recovery.recover(inspection, 0);
			assert.notEqual(copy.id, original.id);
			assert.equal(await store.loadProject(copy.id), null);
			const bundle = await connection.readProjectBundle(copy.id);
			assert.ok(bundle);
			assert.deepEqual(JSON.parse(bundle.document) as unknown, copy);
		});
		assert.deepEqual(await adapter.loadProject(original.id), original);
	} finally {
		if (libraryBefore) Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', libraryBefore);
		else Reflect.deleteProperty(globalThis, 'soundscaperProjectLibraryDesktop');
		if (recoveryBefore) Object.defineProperty(globalThis, 'soundscaperProjectRecoveryDesktop', recoveryBefore);
		else Reflect.deleteProperty(globalThis, 'soundscaperProjectRecoveryDesktop');
		try { await store.close(); }
		finally {
			try { await session?.close(); }
			finally {
				try { await main?.close(); }
				finally { await rm(appDataPath, { recursive: true, force: true }); }
			}
		}
	}
});
