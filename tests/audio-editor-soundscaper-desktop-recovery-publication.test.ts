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
			for (let revision = 0; revision < 8; revision++) {
				await store.saveProject({ ...history, revision, title: `Local shadow ${String(revision)}`,
					metadata: { ...history.metadata, comments: `${history.metadata.comments}local ${String(revision)}` } });
			}
			const readShadow = store.readProjectRecoveryCandidates.bind(store);
			const shadowHistory = await readShadow(history.id);
			assert.ok(shadowHistory.length >= 8);
			let shadowRows = 0;
			const shadowObserver = selectedContext.mock.method(store, 'readProjectRecoveryCandidates', async (projectId: string) => {
				const rows = await readShadow(projectId);
				if (projectId === history.id) shadowRows += rows.length;
				return rows;
			});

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
				assert.equal(shadowRows, 0);

				const staleInspection = await recovery.inspect(history.id);
				assert.equal(shadowRows, shadowHistory.length);
				const selectedKey = inspection.candidates[selectedIndex]?.key;
				const staleIndex = staleInspection.candidates.findIndex(candidate => candidate.key === selectedKey);
				const selectedDocument = [...documents.entries()].find(([, revision]) => revision === selectedRevision)?.[0];
				assert.ok(staleIndex >= 0 && selectedDocument);
				using writer = new DatabaseSync(createSoundscaperDesktopProjectLibraryPaths(appDataPath).databasePath);
				const changedDocument = selectedDocument.replace('Field recording 1', 'Field recording x');
				assert.equal(Buffer.byteLength(changedDocument), Buffer.byteLength(selectedDocument));
				writer.prepare('UPDATE project_revisions SET document_json = ?, project_sha256 = ? WHERE project_id = ? AND project_revision = ?')
					.run(changedDocument, createHash('sha256').update(changedDocument).digest('hex'), history.id, selectedRevision);
				const projectCount = (await connection.listProjects()).projects.length;
				await assert.rejects(recovery.recover(staleInspection, staleIndex), /candidate changed/u);
				assert.equal(shadowRows, shadowHistory.length);
				assert.equal((await connection.listProjects()).projects.length, projectCount);

				const localKey = shadowHistory.find(candidate => candidate.revision === selectedRevision && candidate.kind === 'revision')?.key;
				const localIndex = staleInspection.candidates.findIndex(candidate => candidate.key === localKey);
				assert.ok(localIndex >= 0);
				const { project: localCopy } = await recovery.recover(staleInspection, localIndex);
				assert.equal(localCopy.metadata.comments, `${history.metadata.comments}local ${String(selectedRevision)}`);
				assert.equal(shadowRows, shadowHistory.length * 2);
				assert.equal((await connection.readProjectBundle(history.id))?.document, previous.document);
			} finally {
				shadowObserver.mock.restore();
				observer.mock.restore();
				Object.defineProperty(globalThis, 'soundscaperProjectRecoveryDesktop', oldBridge);
			}
		});
		await context.test('Recovery list merges persisted shadow and native summaries without staging row pairs', async () => {
			const prefix = 'recovery-list-mix-';
			const identity = (index: number) => `${prefix}${String(index).padStart(3, '0')}`;
			for (let index = 0; index < 64; index++) {
				const project = createSoundscaperProject({ id: identity(index), title: `Shadow take ${String(index)}` });
				assert.deepEqual(await store.createProjectIfAbsent(project), project);
			}
			using writer = new DatabaseSync(createSoundscaperDesktopProjectLibraryPaths(appDataPath).databasePath);
			const insert = writer.prepare(`INSERT INTO project_revisions
				(project_id, project_revision, project_sha256, entry_id, relative_file, byte_length, document_json, published_at_ms)
				VALUES (?, 2, ?, ?, ?, ?, ?, 1)`);
			for (let index = 32; index < 96; index++) {
				const id = identity(index);
				const project = createSoundscaperProject({ id, title: `Native take ${String(index)}`, revision: 2 });
				const document = JSON.stringify(project);
				insert.run(id, createHash('sha256').update(document).digest('hex'), `entry-${id}`,
					`${id}/2.json`, Buffer.byteLength(document), document);
			}
			const local = await store.listProjectRecoverySummaries();
			const retained = native.listProjectRecoverySummaries();
			const byNativeId = new Map(retained.map(row => [row.id, row]));
			const localIds = new Set(local.map(({ id }) => id));
			const expected = local.map(row => byNativeId.get(row.id) ?? row).concat(retained.filter(({ id }) => !localIds.has(id)));
			const map = Array.prototype.map;
			let stagedPairs = 0;
			Object.defineProperty(Array.prototype, 'map', { value(this: readonly unknown[], ...args: unknown[]): unknown[] {
				const result = Reflect.apply(map, this, args) as unknown[];
				if (this.length === local.length + retained.length && new Error().stack?.includes('at Proxy.listProjectRecoverySummaries')) {
					stagedPairs += result.length;
				}
				return result;
			} });
			try {
				for (let refresh = 0; refresh < 4; refresh++) assert.deepEqual(await adapter.listProjectRecoverySummaries(), expected);
			} finally { Object.defineProperty(Array.prototype, 'map', { value: map }); }
			assert.equal(stagedPairs, 0, 'summary merging inserts rows directly without allocating pairs');
			assert.equal(expected.find(({ id }) => id === identity(32))?.title, 'Native take 32');
			assert.equal(expected.find(({ id }) => id === identity(0))?.title, 'Shadow take 0');
			const changedDocument = JSON.stringify(createSoundscaperProject({ id: identity(32), title: 'Edited take 32', revision: 2 }));
			writer.prepare('UPDATE project_revisions SET document_json = ?, project_sha256 = ? WHERE project_id = ? AND project_revision = 2')
				.run(changedDocument, createHash('sha256').update(changedDocument).digest('hex'), identity(32));
			assert.deepEqual(await adapter.listProjectRecoverySummaries(),
				expected.map(row => row.id === identity(32) ? { ...row, title: 'Edited take 32' } : row));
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
