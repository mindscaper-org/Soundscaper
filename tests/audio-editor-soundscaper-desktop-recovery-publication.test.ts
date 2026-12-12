/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
	createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths,
} from '../desktop/soundscaper-project-library-contract.ts';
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

		await context.test('recovering one historical selection rereads only that native document', async selectedContext => {
			const revisionCount = 32;
			const history = createSoundscaperProject({ id: 'real-native-recovery-history', title: 'Field recording',
				metadata: { comments: '録音 scratch-preservation · '.repeat(4_096) } });
			const documents = new Map<string, number>();
			let previous: Awaited<ReturnType<typeof connection.finishPublication>> | null = null;
			for (let revision = 0; revision < revisionCount; revision++) {
				const project = { ...history, revision, title: `Field recording ${String(revision)}` };
				const publicationId = revision.toString(16).padStart(48, '0');
				await connection.beginPublication({
					publicationId, project, bodies: [],
					expectedMetadataRevision: previous?.metadataRevision ?? (await connection.listProjects()).metadataRevision,
					expectedProject: previous ? { projectRevision: previous.project.projectRevision, projectSha256: previous.project.sha256 } : null,
				});
				previous = await connection.finishPublication({ publicationId });
				documents.set(previous.document, revision);
			}
			assert.ok(previous);
			const inspection = await recovery.inspect(history.id);
			const selectedRevision = 1;
			const selectedIndex = inspection.candidates.findIndex(candidate => candidate.revision === selectedRevision && candidate.kind === 'revision');
			assert.ok(selectedIndex >= 0);
			assert.equal(inspection.candidates.length, revisionCount);
			assert.ok(inspection.candidates.every(candidate => candidate.status === 'usable'));

			const oldBridge = Object.getOwnPropertyDescriptor(globalThis, 'soundscaperProjectRecoveryDesktop')!;
			const reread: number[] = [];
			let readingNativeCandidate = false;
			let fullReads = 0;
			let selectionReads = 0;
			const parse = JSON.parse;
			const observer = selectedContext.mock.method(JSON, 'parse', (value: string, reviver?: Parameters<typeof parse>[1]): unknown => {
				const revision = documents.get(value);
				if (readingNativeCandidate && revision !== undefined) reread.push(revision);
				return parse(value, reviver) as unknown;
			});
			Object.defineProperty(globalThis, 'soundscaperProjectRecoveryDesktop', {
				...oldBridge,
				value: Object.freeze({
					listProjectRecoverySummaries: async () => native.listProjectRecoverySummaries(),
					readProjectRecoveryCandidates: async (projectId: string) => {
						fullReads += 1;
						readingNativeCandidate = true;
						try { return structuredClone(native.readProjectRecoveryCandidates(projectId)); }
						finally { readingNativeCandidate = false; }
					},
					readProjectRecoveryCandidate: async (projectId: string, revision: number) => {
						selectionReads += 1;
						readingNativeCandidate = true;
						try { return structuredClone(native.readProjectRecoveryCandidate({ projectId, revision })); }
						finally { readingNativeCandidate = false; }
					},
				}),
			});
			try {
				const result = await recovery.recover(inspection, selectedIndex);
				assert.equal(result.sourceRevision, selectedRevision);
				assert.notEqual(result.project.id, history.id);
				assert.equal(result.project.metadata.comments, history.metadata.comments);
				assert.deepEqual(await adapter.loadProject(result.project.id), result.project);
				assert.equal((await connection.readProjectBundle(history.id))?.document, previous.document);
				assert.deepEqual(reread, [selectedRevision]);
				assert.deepEqual({ fullReads, selectionReads }, { fullReads: 0, selectionReads: 1 });

				const staleInspection = await recovery.inspect(history.id);
				const staleIndex = staleInspection.candidates.findIndex(candidate => candidate.revision === selectedRevision && candidate.kind === 'revision');
				const selectedDocument = [...documents.entries()].find(([, revision]) => revision === selectedRevision)?.[0];
				assert.ok(staleIndex >= 0 && selectedDocument);
				using writer = new DatabaseSync(createSoundscaperDesktopProjectLibraryPaths(appDataPath).databasePath);
				const changedDocument = selectedDocument.replace('Field recording 1', 'Field recording x');
				assert.equal(Buffer.byteLength(changedDocument), Buffer.byteLength(selectedDocument));
				writer.prepare('UPDATE project_revisions SET document_json = ?, project_sha256 = ? WHERE project_id = ? AND project_revision = ?')
					.run(changedDocument, createHash('sha256').update(changedDocument).digest('hex'), history.id, selectedRevision);
				const projectCount = (await connection.listProjects()).projects.length;
				await assert.rejects(recovery.recover(staleInspection, staleIndex), /candidate changed/u);
				assert.equal((await connection.listProjects()).projects.length, projectCount);
			} finally {
				observer.mock.restore();
				Object.defineProperty(globalThis, 'soundscaperProjectRecoveryDesktop', oldBridge);
			}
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
