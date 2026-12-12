/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
	createSoundscaperDesktopProjectLibraryHandshake,
} from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from
	'../desktop/soundscaper-project-library-main.ts';
import { ProjectDuplicationIndeterminateError } from
	'../src/common/editor/storage/project-duplication.ts';
import type { SourcePcmChunk } from '../src/common/editor/storage/source-read-repository.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from
	'../src/common/editor/project-media-factory.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import {
	connectSoundscaperDesktopProjectLibraryRenderer,
	SoundscaperDesktopProjectLibraryCommittedError,
	SoundscaperDesktopProjectLibraryIndeterminateError,
	type SoundscaperDesktopProjectLibraryShadowStore,
} from '../src/soundscaper/desktop-project-library-renderer.ts';
import { createSoundscaperDesktopProjectStoreAdapter } from
	'../src/soundscaper/desktop-project-library-store-adapter.ts';
import { SOUNDSCAPER_DESKTOP_DELETE_INTENT_SETTING_PREFIX } from
	'../src/soundscaper/desktop-project-library-delete-intents.ts';
import type { SoundscaperDesktopProjectRecoveryBridge } from
	'../src/soundscaper/desktop-project-recovery-bridge.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { SOUNDSCAPER_PROJECT_RUNTIME_PROFILE } from
	'../src/soundscaper/editor-project-runtime-profile.ts';
import { createSoundscaperProjectStore } from '../src/soundscaper/editor-project-store.ts';
import {
	validateSoundscaperProject,
	type SoundscaperProject,
} from '../src/soundscaper/editor-project-validation.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
import { LOST_REPLY, soundscaperBridge, type ReplyFaults, type DesktopLibraryBridgeHooks } from './helpers/soundscaper-desktop-library-bridge.ts';
import { assertColdFreezeShadowReceiptRefused } from './helpers/soundscaper-desktop-freeze-shadow-receipt.ts';

const PROJECT_ID = 'desktop-conditional-publication';

test('Soundscaper desktop conditional saves publish and compare against main authority', async (context) => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-conditional-publication-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath: root,
		owner: { product: 'soundscaper', processId: 971, instanceId: 'conditional-publication' },
		handshake,
		onLeaseLost: () => undefined,
		testControl: null,
	});
	const session = main.openSession(handshake);
	const indexedDB = createInstrumentedIndexedDB();
	const store = createSoundscaperProjectStore({
		indexedDB,
		preferOpfs: false,
		storageManager: persistentStorage(),
	});
	await store.ready();
	const replyFaults: ReplyFaults = {};
	const bridgeHooks: DesktopLibraryBridgeHooks = {};
	const priorDesktop = Object.getOwnPropertyDescriptor(globalThis, 'soundscaperProjectLibraryDesktop');
	const priorRecovery = Object.getOwnPropertyDescriptor(globalThis, 'soundscaperProjectRecoveryDesktop');
	Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', {
		configurable: true,
		enumerable: true,
		value: Object.freeze({ v1: soundscaperBridge(main, session, handshake, replyFaults, bridgeHooks) }),
	});
	Object.defineProperty(globalThis, 'soundscaperProjectRecoveryDesktop', {
		configurable: true,
		value: Object.freeze({
			readProjectRecoveryCandidates: async id => main.readProjectRecoveryCandidates(id),
			listProjectRecoverySummaries: async () => main.listProjectRecoverySummaries(),
		} satisfies SoundscaperDesktopProjectRecoveryBridge),
	});
	try {
		const renderer = await connectSoundscaperDesktopProjectLibraryRenderer(
			SOUNDSCAPER_PROJECT_RUNTIME_PROFILE,
			{ store: store as unknown as SoundscaperDesktopProjectLibraryShadowStore },
		);
		assert.ok(renderer);
		const adapter = createSoundscaperDesktopProjectStoreAdapter(
			SOUNDSCAPER_PROJECT_RUNTIME_PROFILE,
			{ localStore: store, desktopProjectLibrary: renderer },
		);
		const base = createSoundscaperProject({
			id: PROJECT_ID, title: 'Base', now: '2026-08-30T10:00:00.000Z',
		});
		const first = advance(base, 1, 'First', '2026-08-30T10:01:00.000Z');
		const concurrent = advance(first, 2, 'Concurrent', '2026-08-30T10:02:00.000Z');
		const stale = advance(concurrent, 3, 'Stale contender', '2026-08-30T10:03:00.000Z');

		assert.deepEqual(await adapter.createScapeProjectIfAbsent(base), base);
		const catalogAfterCreate = await session.listProjects();
		assert.deepEqual(await adapter.saveProject(base), base,
			'a forced save of the unchanged prepared snapshot is an idempotent publication');
		assert.deepEqual(await session.listProjects(), catalogAfterCreate,
			'an idempotent save does not advance the durable catalog revision');
		assert.deepEqual(await adapter.saveProjectIfCurrent(base, first), first);
		assert.deepEqual(await authoritativeProject(session, PROJECT_ID), first);

		await context.test('an unchanged save returns a document detached from the private load witness', async () => {
			const unchanged = await adapter.saveProject(first);
			(unchanged.metadata as { title: string }).title = 'Caller-only title';
			assert.deepEqual(await adapter.saveProject(first), first);
			assert.deepEqual(await authoritativeProject(session, PROJECT_ID), first);
		});

		await context.test('an unchanged save honors cancellation before its renderer queue entry runs', async () => {
			assert.deepEqual(await renderer.readProject(PROJECT_ID), first);
			const aborter = new AbortController();
			const reason = new DOMException('Queued save cancelled.', 'AbortError');
			const save = renderer.publishProject({ project: first, signal: aborter.signal });
			aborter.abort(reason);
			await assert.rejects(save, error => error === reason);
			assert.deepEqual(await renderer.publishProject({ project: first }), first);
		});

		await context.test('an unchanged fenced save honors cancellation upon native verification', async () => {
			const token = await renderer.claimProjectWriteFence(PROJECT_ID);
			const aborter = new AbortController();
			const reason = new DOMException('Fenced save cancelled.', 'AbortError');
			bridgeHooks.onFenceReply = () => aborter.abort(reason);
			try {
				await assert.rejects(renderer.publishProjectIfCurrentWithWriteFence(first, first, token, { signal: aborter.signal }), error => error === reason);
			} finally { delete bridgeHooks.onFenceReply; }
			assert.deepEqual(await renderer.publishProjectIfCurrentWithWriteFence(first, first, token), first);
		});

		await publishDirectly(session, concurrent, '11'.repeat(24));
		assert.equal(await adapter.saveProjectIfCurrent(first, stale), null);
		assert.deepEqual(await authoritativeProject(session, PROJECT_ID), concurrent);
		const shadowBeforeRefusedRestore = await store.loadProject(PROJECT_ID);
		assert.equal(await adapter.restoreProjectSnapshotIfCurrent(PROJECT_ID, concurrent, {
			current: first,
			revisions: [{ revision: 1, project: first }, { revision: 0, project: base }],
		}), false);
		assert.deepEqual(await store.loadProject(PROJECT_ID), shadowBeforeRefusedRestore);
		assert.deepEqual(await authoritativeProject(session, PROJECT_ID), concurrent);
		const oldFence = await adapter.claimProjectWriteFence(PROJECT_ID);
		const currentFence = await adapter.claimProjectWriteFence(PROJECT_ID);
		const fenced = advance(concurrent, 3, 'Fenced', '2026-08-30T10:04:00.000Z');
		assert.notEqual(oldFence, currentFence);
		assert.equal(await adapter.saveProjectIfCurrentWithWriteFence(concurrent, concurrent, oldFence), null);
		assert.deepEqual(await adapter.saveProjectIfCurrentWithWriteFence(
			concurrent, concurrent, currentFence,
		), concurrent);
		assert.equal(await adapter.saveProjectIfCurrentWithWriteFence(concurrent, fenced, oldFence), null,
			'a newer main claim invalidates a token before any successor save');
		assert.deepEqual(await authoritativeProject(session, PROJECT_ID), concurrent);
		assert.deepEqual(await adapter.saveProjectIfCurrentWithWriteFence(concurrent, fenced, currentFence), fenced);
		assert.deepEqual(await authoritativeProject(session, PROJECT_ID), fenced);
		const bundle = await session.readProjectBundle(PROJECT_ID);
		assert.ok(bundle);
		await assert.rejects(session.beginPublication({
			publicationId: '22'.repeat(24),
			expectedMetadataRevision: bundle.metadataRevision,
			expectedProject: {
				projectRevision: bundle.project.projectRevision,
				projectSha256: bundle.project.sha256,
			},
			project: advance(fenced, 4, 'Wrong expected', '2026-08-30T10:05:00.000Z'),
			bodies: [],
			writeFence: currentFence,
			expectedDocument: { ...fenced, title: 'Not current' },
		}), /write-fence/u);
		assert.deepEqual(await authoritativeProject(session, PROJECT_ID), fenced);

		const catalog = await adapter.listProjects();
		assert.ok(catalog.some((project) => project.id === PROJECT_ID && project.title === 'Fenced'));
		assert.deepEqual(await adapter.loadProject(PROJECT_ID), fenced);
		assert.deepEqual(await adapter.loadProject(PROJECT_ID, { revision: 0 }), base,
			'a revision-pinned read stays in the local shadow');
		await assert.rejects(adapter.loadProject(PROJECT_ID, { revision: -1 }), /revision is invalid/u);
		await assert.rejects(adapter.loadProject(PROJECT_ID, { signal: 'not a signal' }), /AbortSignal/u);
		await assert.rejects(adapter.saveProject(fenced, { unexpected: true }), /unsupported fields/u);
		assert.equal(await adapter.createProjectIfAbsent(base), null,
			'desktop authority refuses to recreate an occupied project');
		assert.equal(await adapter.createScapeProjectIfAbsent(base), null);
		await assert.rejects(adapter.duplicateProject(PROJECT_ID, { id: '' }), /project id is invalid/u);

		const stateBytes = Uint8Array.of(2, 4, 6, 8);
		const stateDescriptor = await renderer.persistNativePluginState(stateBytes);
		assert.deepEqual(await adapter.persistNativePluginStateBody(stateBytes, stateDescriptor), stateDescriptor);
		assert.deepEqual(await adapter.getNativePluginStateBodyMetadata(stateDescriptor.bodyId), {
			byteLength: stateBytes.byteLength, sha256: stateDescriptor.sha256,
		});
		assert.deepEqual(await adapter.loadNativePluginStateBody(stateDescriptor.bodyId), stateBytes);
		await assert.rejects(adapter.persistNativePluginStateBody(stateBytes, {
			...stateDescriptor, byteLength: stateDescriptor.byteLength + 1,
		}), /changed its expected identity/u);
		await assert.rejects(adapter.loadNativePluginStateBody('project:missing-body'), /content-addressed/u);
		await assert.rejects(adapter.getNativePluginStateBodyMetadata('native-plugin-state:bad'), /digest is invalid/u);
		assert.equal(await adapter.loadNativePluginStateBody(`native-plugin-state:${'fe'.repeat(32)}`), null);
		await assert.rejects(adapter.persistNativePluginStateBody(new Uint8Array(new SharedArrayBuffer(4)), stateDescriptor),
			/ordinary Uint8Array/u);
		assert.deepEqual(await adapter.loadNativePluginStateBody(stateDescriptor.bodyId), stateBytes);

		const copied = await adapter.duplicateProject(PROJECT_ID, {
			id: `${PROJECT_ID}-copy`, title: 'Desktop copy',
		});
		assert.ok(validateSoundscaperProject(copied));
		assert.equal(copied.id, `${PROJECT_ID}-copy`);
		assert.equal(copied.title, 'Desktop copy');
		assert.deepEqual(await authoritativeProject(session, `${PROJECT_ID}-copy`), copied);
		assert.equal(await adapter.deleteProjectIfCurrent(advance(copied, 1, 'Changed',
			'2026-08-30T10:06:00.000Z')), false);
		assert.deepEqual(await authoritativeProject(session, `${PROJECT_ID}-copy`), copied);
		assert.equal(await adapter.deleteProjectIfCurrent(copied), true);
		assert.equal(await session.readProjectBundle(`${PROJECT_ID}-copy`), null);
		await adapter.deleteProject(PROJECT_ID);
		assert.equal(await session.readProjectBundle(PROJECT_ID), null);
		assert.equal(await adapter.loadProject(PROJECT_ID), null);

		await context.test('lost replies recover only the exact main publication, duplicate and delete', async () => {
			const sourceId = `${PROJECT_ID}-recovery`;
			const copyId = `${sourceId}-copy`;
			const source = createSoundscaperProject({
				id: sourceId, title: 'Recovery source', now: '2026-08-30T10:07:00.000Z',
			});
			const updated = advance(source, 1, 'Recovery update', '2026-08-30T10:08:00.000Z');
			const initiallyEmpty = await session.listProjects();

			replyFaults.beginPublication = 'before';
			await assert.rejects(adapter.createScapeProjectIfAbsent(source), error => error === LOST_REPLY);
			assert.deepEqual(await session.listProjects(), initiallyEmpty);
			assert.equal(await store.loadProject(sourceId), null);

			replyFaults.finishPublication = 'after';
			assert.deepEqual(await adapter.createScapeProjectIfAbsent(source), source);
			assert.deepEqual(await authoritativeProject(session, sourceId), source);
			assert.deepEqual(await store.loadProject(sourceId), source);

			const beforeUpdate = await session.listProjects();
			replyFaults.beginPublication = 'before';
			await assert.rejects(adapter.saveProjectIfCurrent(source, updated), error => error === LOST_REPLY);
			assert.deepEqual(await session.listProjects(), beforeUpdate);
			assert.deepEqual(await authoritativeProject(session, sourceId), source);
			assert.deepEqual(await store.loadProject(sourceId), source);

			const copyOptions = { id: copyId, title: 'Recovered copy' };
			replyFaults.duplicateProject = 'before';
			await assert.rejects(adapter.duplicateProject(sourceId, copyOptions), error => error === LOST_REPLY);
			assert.equal(await session.readProjectBundle(copyId), null);
			assert.equal(await store.loadProject(copyId), null);
			assert.deepEqual(await session.listProjects(), beforeUpdate);

			replyFaults.duplicateProject = 'after';
			const copied = await adapter.duplicateProject(sourceId, copyOptions);
			assert.equal(copied.id, copyId);
			assert.equal(copied.title, copyOptions.title);
			assert.deepEqual(await authoritativeProject(session, copyId), copied);
			assert.deepEqual(await store.loadProject(copyId), copied);
			assert.deepEqual(await authoritativeProject(session, sourceId), source);

			const beforeDelete = await session.listProjects();
			replyFaults.deleteProject = 'before';
			await assert.rejects(adapter.deleteProject(copyId), error => error === LOST_REPLY);
			assert.deepEqual(await session.listProjects(), beforeDelete);
			assert.deepEqual(await store.loadProject(copyId), copied);
			assert.deepEqual(await adapter.loadProject(copyId), copied);

			replyFaults.deleteProject = 'after';
			await adapter.deleteProject(copyId);
			assert.equal(await session.readProjectBundle(copyId), null);
			assert.equal(await store.loadProject(copyId), null);
			assert.deepEqual(await authoritativeProject(session, sourceId), source);
		});

		await context.test('committed main writes and deletion survive a failed renderer shadow', async child => {
			const sourceId = `${PROJECT_ID}-shadow`;
			const copyId = `${sourceId}-copy`;
			const source = createSoundscaperProject({
				id: sourceId, title: 'Main-owned source', now: '2026-08-30T10:09:00.000Z',
			});
			indexedDB.failNextPutForStore('projects');
			await assert.rejects(adapter.createScapeProjectIfAbsent(source), (error: unknown) =>
				error instanceof SoundscaperDesktopProjectLibraryCommittedError
				&& error.operation === 'publication' && error.projectId === sourceId);
			assert.deepEqual(await authoritativeProject(session, sourceId), source);
			assert.equal(await store.loadProject(sourceId), null);
			assert.deepEqual(await adapter.loadProject(sourceId), source);
			assert.deepEqual(await store.loadProject(sourceId), source);

			indexedDB.failNextPutForStore('projects');
			await assert.rejects(adapter.duplicateProject(sourceId, { id: copyId, title: 'Main-owned copy' }),
				(error: unknown) => error instanceof ProjectDuplicationIndeterminateError && error.projectId === copyId);
			assert.equal(await store.loadProject(copyId), null);
			const copied = await adapter.loadProject(copyId);
			assert.ok(copied);
			assert.equal(copied.title, 'Main-owned copy');
			assert.deepEqual(copied, await authoritativeProject(session, copyId));
			assert.deepEqual(copied, await store.loadProject(copyId));

			const report = child.mock.method(console, 'error', () => undefined);
			indexedDB.failNextDeleteForStore('projects');
			await adapter.deleteProject(copyId);
			assert.equal(await session.readProjectBundle(copyId), null);
			assert.deepEqual(await store.loadProject(copyId), copied);
			assert.deepEqual(report.mock.calls.map(({ arguments: args }) => args), [
				['A deleted desktop project could not be removed from this product local cache.'],
			]);
			assert.deepEqual(await Promise.all([adapter.loadProject(copyId), adapter.loadProject(copyId)]), [null, null]);
			assert.equal(await store.loadProject(copyId), null);
			assert.deepEqual(await authoritativeProject(session, sourceId), source);
		});

		await context.test('aborting a read does not abort the shared committed delete cleanup', async child => {
			const project = createSoundscaperProject({ id: `${PROJECT_ID}-delete-cancel`, title: 'Cancelled read' });
			assert.deepEqual(await adapter.createScapeProjectIfAbsent(project), project);
			child.mock.method(console, 'error', () => undefined);
			indexedDB.failNextDeleteForStore('projects');
			await adapter.deleteProject(project.id);
			const controller = new AbortController();
			const reason = new DOMException('The project read was cancelled.', 'AbortError');
			indexedDB.onNextGetForStore('projects', () => controller.abort(reason));
			await assert.rejects(adapter.loadProject(project.id, { signal: controller.signal }), error => error === reason);
			assert.equal(await adapter.loadProject(project.id), null);
			assert.equal(await store.loadProject(project.id), null);
		});

		await context.test('committed exact rollback deletes retry interrupted shadow and intent cleanup', async child => {
			child.mock.method(console, 'error', () => undefined);
			for (const failingStore of ['projects', 'settings']) {
				const project = createSoundscaperProject({ id: `${PROJECT_ID}-rollback-${failingStore}`, title: 'Rollback copy' });
				assert.deepEqual(await adapter.createScapeProjectIfAbsent(project), project);
				indexedDB.failNextDeleteForStore(failingStore);
				await assert.rejects(adapter.deleteProjectIfCurrent(project), (error: unknown) =>
					error instanceof SoundscaperDesktopProjectLibraryCommittedError
					&& error.operation === 'delete' && error.projectId === project.id);
				assert.equal(await session.readProjectBundle(project.id), null);
				assert.equal(await adapter.loadProject(project.id), null);
				assert.equal(await store.loadProject(project.id), null);
				const intents = await store.settingsRepository.listByPrefix(SOUNDSCAPER_DESKTOP_DELETE_INTENT_SETTING_PREFIX);
				assert.ok(intents.every(intent => intent.projectId !== project.id));
			}
		});

		await context.test('ambiguous replies preserve intervening main edits without publishing a shadow', async () => {
			const sourceId = `${PROJECT_ID}-concurrent`;
			const source = createSoundscaperProject({
				id: sourceId, title: 'Source', now: '2026-08-30T10:11:00.000Z',
			});
			const update = advance(source, 1, 'Original update', '2026-08-30T10:12:00.000Z');
			const latest = advance(update, 2, 'Concurrent update', '2026-08-30T10:13:00.000Z');
			assert.deepEqual(await adapter.createScapeProjectIfAbsent(source), source);
			replyFaults.finishPublication = { when: 'after', interleave: () => publishDirectly(session, latest, '31'.repeat(24)) };
			await assert.rejects(adapter.saveProjectIfCurrent(source, update), (error: unknown) =>
				isIndeterminateReply(error, 'publication', sourceId, /divergent project outcome/u));
			assert.deepEqual(await authoritativeProject(session, sourceId), latest);
			assert.deepEqual(await store.loadProject(sourceId), source);
			const recovery = await adapter.readProjectRecoveryCandidates(sourceId);
			assert.deepEqual(recovery[0], {
				key: `desktop:${sourceId}:2`, kind: 'current', revision: 2, project: latest,
			});
			assert.ok(recovery.some(({ key, revision }) => key === 'current' && revision === 0));
			const summaries = await adapter.listProjectRecoverySummaries();
			assert.deepEqual(summaries.filter(({ id }) => id === sourceId), [{ id: sourceId, title: latest.title, revision: 2 }]);
			assert.deepEqual(await store.loadProject(sourceId), source, 'salvage reads never reconcile the active shadow');
			assert.deepEqual(await adapter.loadProject(sourceId), latest);

			const collision = createSoundscaperProject({
				id: `${sourceId}-copy`, title: 'Another project', now: '2026-08-30T10:14:00.000Z',
			});
			replyFaults.duplicateProject = { when: 'before', interleave: () => publishDirectly(session, collision, '32'.repeat(24)) };
			await assert.rejects(adapter.duplicateProject(sourceId, { id: collision.id, title: 'Intended copy' }),
				(error: unknown) => error instanceof ProjectDuplicationIndeterminateError
					&& isIndeterminateReply(error.cause, 'duplicate', collision.id, /contains another V21 project/u));
			assert.deepEqual(await authoritativeProject(session, collision.id), collision);
			assert.equal(await store.loadProject(collision.id), null);
			await assert.rejects(adapter.deleteProject(sourceId), /authoritative desktop +load witness/u);
			assert.deepEqual(await adapter.loadProject(sourceId), latest);

			const unrelated = advance(collision, 1, 'Unrelated edit', '2026-08-30T10:15:00.000Z');
			replyFaults.deleteProject = { when: 'after', interleave: () => publishDirectly(session, unrelated, '33'.repeat(24)) };
			await assert.rejects(adapter.deleteProject(sourceId), (error: unknown) =>
				isIndeterminateReply(error, 'delete', sourceId, /inexact catalog revision/u));
			assert.equal(await session.readProjectBundle(sourceId), null);
			assert.deepEqual(await store.loadProject(sourceId), latest);
			assert.deepEqual(await authoritativeProject(session, collision.id), unrelated);
		});

		await context.test('renderer uploads frozen PCM and a reopened shadow reacquires the exact body', async child => {
			const pcm = Float32Array.of(0.25, -0.5);
			const bytes = new Uint8Array(4 + pcm.byteLength);
			const encoded = new DataView(bytes.buffer);
			encoded.setUint32(0, pcm.length, true);
			pcm.forEach((value, frame) => { encoded.setFloat32(4 + frame * Float32Array.BYTES_PER_ELEMENT, value, true); });
			const sha256 = digestBytes(bytes);
			const source = createAudioSource({
				id: 'freeze-input', storageKey: 'freeze-input', name: 'Input', frameCount: pcm.length,
				channelCount: 1, sampleRate: 48_000, originalSampleRate: 48_000, chunkFrames: pcm.length,
				mimeType: 'audio/wav', sampleFormat: 'float32', contentSha256: sha256,
			});
			const frozen = createAudioSource({ ...source, id: 'freeze-output', storageKey: 'derived:freeze-output' });
			for (const part of [source, frozen]) {
				const writer = await store.beginSourceWrite(String(part.storageKey), {
					name: part.name, mimeType: 'audio/wav', sampleRate: 48_000, channelCount: 1, chunkFrames: pcm.length,
				});
				await writer.write([pcm]);
				await writer.commit();
			}
			const clip = createAudioClip({ id: 'freeze-clip', sourceId: source.id, durationFrames: pcm.length });
			const voice = createAudioTrack({ id: 'frozen-voice', clipIds: [clip.id], audioFreeze: {
				schemaVersion: 1, derivedSourceId: frozen.id, inputDigestSha256: sha256,
				rackDigestSha256: sha256, automationDigestSha256: sha256, freshnessDigestSha256: sha256,
				renderStartFrame: 0, renderFrameCount: pcm.length, capturePosition: 'post-insert-pre-strip',
			} });
			const project = createSoundscaperProject({
				id: `${PROJECT_ID}-frozen`, title: 'Frozen voice', now: '2026-08-30T10:10:00.000Z',
				sources: [source, frozen], clips: [clip], tracks: [voice],
			});
			assert.deepEqual(await adapter.createScapeProjectIfAbsent(project), project);
			const visible = await session.readProjectBundle(project.id);
			assert.ok(visible);
			assert.equal(visible.bodies.length, 1);
			const [body] = visible.bodies;
			assert.ok(body);
			assert.equal(body.sourceId, frozen.id);
			assert.equal(body.sha256, sha256);
			assert.deepEqual(await session.readBodyChunk({
				projectId: project.id, metadataRevision: visible.metadataRevision,
				projectRevision: visible.project.projectRevision, projectSha256: visible.project.sha256,
				body, offset: 0, length: bytes.byteLength,
			}), bytes);

			const freshIndexedDB = createInstrumentedIndexedDB();
			const reopenedStore = createSoundscaperProjectStore({
				indexedDB: freshIndexedDB, preferOpfs: false, storageManager: persistentStorage(),
			});
			child.after(() => reopenedStore.close());
			await reopenedStore.ready();
			const reopened = await connectSoundscaperDesktopProjectLibraryRenderer(
				SOUNDSCAPER_PROJECT_RUNTIME_PROFILE,
				{ store: reopenedStore as unknown as SoundscaperDesktopProjectLibraryShadowStore },
			);
			assert.ok(reopened);
			const storageKey = String(frozen.storageKey);
			replyFaults.readBodyChunk = 'before';
			await assert.rejects(reopened.readProject(project.id), error => error === LOST_REPLY);
			assert.equal(await reopenedStore.getSourceMetadata(storageKey), null);
			assert.equal(await reopenedStore.loadProject(project.id), null);

			freshIndexedDB.failNextPutForStore('projects');
			await assert.rejects(reopened.readProject(project.id), /put|transaction/iu);
			assert.equal(await reopenedStore.getSourceMetadata(storageKey), null);
			assert.equal(await reopenedStore.loadProject(project.id), null);
			assert.deepEqual(await authoritativeProject(session, project.id), project);

			const foreignPcm = Float32Array.of(0.75, -0.5);
			const foreignWriter = await reopenedStore.beginSourceWrite(storageKey, {
				name: frozen.name, mimeType: 'audio/wav', sampleRate: 48_000, channelCount: 1, chunkFrames: pcm.length,
			});
			await foreignWriter.write([foreignPcm]);
			const retained = await foreignWriter.commit();
			await assert.rejects(reopened.readProject(project.id), /changed canonical PCM bytes/u);
			assert.equal(await reopenedStore.loadProject(project.id), null);
			const foreignChunks = await readPcmChunks(reopenedStore, storageKey);
			assert.deepEqual(foreignChunks, [{ index: 0, frames: pcm.length, channels: [foreignPcm] }]);
			assert.equal(await reopenedStore.discardSourceIfCurrent(retained), true);

			await assertColdFreezeShadowReceiptRefused(child, { reopened, reopenedStore, session, project, visible });
			assert.deepEqual(await reopened.readProject(project.id), project);
			const chunks = await readPcmChunks(reopenedStore, storageKey);
			assert.deepEqual(chunks, [{ index: 0, frames: pcm.length, channels: [pcm] }]);
		});
	} finally {
		if (priorRecovery) Object.defineProperty(globalThis, 'soundscaperProjectRecoveryDesktop', priorRecovery);
		else Reflect.deleteProperty(globalThis, 'soundscaperProjectRecoveryDesktop');
		if (priorDesktop) Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', priorDesktop);
		else Reflect.deleteProperty(globalThis, 'soundscaperProjectLibraryDesktop');
		await store.close();
		await session.close();
		await main.close();
		await rm(root, { recursive: true, force: true });
	}
});

type SoundscaperSession = ReturnType<SoundscaperDesktopProjectLibraryMain['openSession']>;

async function publishDirectly(
	session: SoundscaperSession,
	project: SoundscaperProject,
	publicationId: string,
): Promise<void> {
	const current = await session.readProjectBundle(String(project.id));
	await session.beginPublication({
		publicationId,
		expectedMetadataRevision: current?.metadataRevision ?? (await session.listProjects()).metadataRevision,
		expectedProject: current ? {
			projectRevision: current.project.projectRevision,
			projectSha256: current.project.sha256,
		} : null,
		project,
		bodies: [],
	});
	await session.finishPublication({ publicationId });
}

function isIndeterminateReply(
	error: unknown,
	operation: SoundscaperDesktopProjectLibraryIndeterminateError['operation'],
	projectId: string,
	reason: RegExp,
): boolean {
	return error instanceof SoundscaperDesktopProjectLibraryIndeterminateError
		&& error.operation === operation && error.projectId === projectId
		&& error.cause instanceof AggregateError && error.cause.errors[0] === LOST_REPLY
		&& error.cause.errors[1] instanceof Error && reason.test(error.cause.errors[1].message);
}

async function authoritativeProject(
	session: SoundscaperSession,
	projectId: string,
): Promise<unknown> {
	const snapshot = await session.readProjectBundle(projectId);
	assert.ok(snapshot);
	return JSON.parse(snapshot.document) as unknown;
}

function advance(
	project: SoundscaperProject,
	revision: number,
	title: string,
	updatedAt: string,
): SoundscaperProject {
	return Object.freeze({ ...project, revision, title, updatedAt });
}

async function readPcmChunks(store: ReturnType<typeof createSoundscaperProjectStore>, storageKey: string) {
	const chunks: SourcePcmChunk[] = [];
	for await (const chunk of store.readSourceChunks(storageKey)) chunks.push(chunk);
	return chunks;
}

function persistentStorage(): StorageManager {
	return {
		estimate: async () => ({ usage: 0, quota: 1024 * 1024 * 1024 }),
		persisted: async () => true,
		persist: async () => true,
	} as unknown as StorageManager;
}
