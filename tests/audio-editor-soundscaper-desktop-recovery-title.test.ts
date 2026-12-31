/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import test from 'node:test';
import { BlobReader, BlobWriter, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { createSoundscaperDesktopProjectLibraryHandshake } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { pruneTemporaryProjects } from '../src/common/editor/controller/document/project-file-saving-composition.ts';
import { createFencedProjectLockAcquisition } from '../src/common/editor/controller/document/project-lock-service.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import {
	connectSoundscaperDesktopProjectLibraryRenderer, type SoundscaperDesktopProjectLibraryShadowStore,
} from '../src/soundscaper/desktop-project-library-renderer.ts';
import { createSoundscaperDesktopProjectStoreAdapter } from '../src/soundscaper/desktop-project-library-store-adapter.ts';
import { createSoundscaperProjectRecoveryActions } from '../src/soundscaper/editor-project-recovery-service.ts';
import { createSoundscaperAudioEditorController } from '../src/soundscaper/editor-controller.ts';
import { soundscaperProjectTitleWithSuffix, soundscaperRecoveryTitle } from '../src/soundscaper/editor-project-copy-title.ts';
import { createSoundscaperEditorProjectEnvironment } from '../src/soundscaper/editor-project-environment.ts';
import { SOUNDSCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/soundscaper/editor-project-runtime-profile.ts';
import { createSoundscaperEphemeralProjectStore, createSoundscaperProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject, type SoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
import { soundscaperBridge } from './helpers/soundscaper-desktop-library-bridge.ts';
import { captureTestProperty } from './helpers/test-property-override.ts';
import { allocateTestTempDirectory } from './helpers/test-temp-directory.ts';

const PREFIX = `${'é'.repeat(505)}x`;
const LONG_TITLE = `${PREFIX}😀${'b'.repeat(9)}`;
const SHORT_TITLE = 'Field recording 🎙';

void test('short generated titles need no bounded UTF-8 output buffer', context => {
	const observed = context.mock.method(TextEncoder.prototype, 'encodeInto');
	let count: number;
	try {
		assert.equal(soundscaperRecoveryTitle(SHORT_TITLE), `${SHORT_TITLE} (recovered)`);
		assert.equal(soundscaperProjectTitleWithSuffix('春の収録', ' копия'), '春の収録 копия');
		assert.equal(soundscaperProjectTitleWithSuffix('Podcast', ' copy'), 'Podcast copy');
		count = observed.mock.callCount();
		assert.equal(soundscaperRecoveryTitle(LONG_TITLE), `${PREFIX} (recovered)`);
		assert.equal(observed.mock.callCount(), count + 1);
	} finally { observed.mock.restore(); }
	assert.equal(count, 0);
});

void test('desktop project copies persist bounded UTF-8 titles', async context => {
	const appDataPath = await allocateTestTempDirectory('soundscaper-recovery-title-');
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const store = createSoundscaperProjectStore({ indexedDB: createInstrumentedIndexedDB(), preferOpfs: false,
		storageManager: { estimate: async () => ({ usage: 0, quota: 1024 ** 3 }),
			persisted: async () => true, persist: async () => true } as StorageManager,
	});
	let main: SoundscaperDesktopProjectLibraryMain | undefined;
	let session: ReturnType<SoundscaperDesktopProjectLibraryMain['openSession']> | undefined;
	const restoreSoundscaperProjectLibraryDesktop = captureTestProperty(globalThis, 'soundscaperProjectLibraryDesktop');
	const restoreSoundscaperProjectRecoveryDesktop = captureTestProperty(globalThis, 'soundscaperProjectRecoveryDesktop');
	try {
		const native = await SoundscaperDesktopProjectLibraryMain.start({ appDataPath, handshake,
			owner: { product: 'soundscaper', processId: process.pid, instanceId: 'recovery-title' },
			onLeaseLost: () => undefined, testControl: null,
		});
		main = native;
		const connection = native.openSession(handshake);
		session = connection;
		let beforeNativeDelete: (() => Promise<void>) | undefined;
		const bridge = Object.freeze({ ...soundscaperBridge(native, connection, handshake, {}),
			async deleteProject(request: unknown) {
				const interleave = beforeNativeDelete;
				beforeNativeDelete = undefined;
				await interleave?.();
				return connection.deleteProject(request);
			},
		});
		Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', {
			configurable: true, enumerable: true, value: Object.freeze({ v1: bridge }),
		});
		Object.defineProperty(globalThis, 'soundscaperProjectRecoveryDesktop', {
			configurable: true, enumerable: true, value: Object.freeze({
				listProjectRecoverySummaries: async () => native.listProjectRecoverySummaries(),
				readProjectRecoveryCandidates: async (projectId: string) => native.readProjectRecoveryCandidates(projectId),
			}),
		});
		await store.ready();
		const renderer = await connectSoundscaperDesktopProjectLibraryRenderer(PROFILE,
			{ store: store as SoundscaperDesktopProjectLibraryShadowStore });
		assert.ok(renderer);
		const adapter = createSoundscaperDesktopProjectStoreAdapter(PROFILE, { localStore: store, desktopProjectLibrary: renderer });
		assert.equal(Buffer.byteLength(LONG_TITLE), 1_024);

		await context.test('native temporary retention prunes closed copies with catalog timestamps and titles', async () => {
			const closed = [
				createSoundscaperProject({ id: 'temporary-short', title: SHORT_TITLE, now: '2025-01-01T00:00:00.000Z' }),
				createSoundscaperProject({ id: 'temporary-long', title: `${LONG_TITLE} copy`, now: '2025-01-02T00:00:00.000Z' }),
			];
			const mainProject = createSoundscaperProject({ id: 'temporary-open' });
			for (const project of [...closed, mainProject]) await adapter.createProjectIfAbsent(project);
			const summaries = await adapter.listProjects();
			assert.equal(summaries.find(row => row.id === closed[0].id)?.title, closed[0].title);
			assert.notEqual(summaries.find(row => row.id === closed[0].id)?.updatedAt, closed[0].updatedAt);
			assert.notEqual(summaries.find(row => row.id === closed[1].id)?.title, closed[1].title);
			const changed = await pruneTemporaryProjects({ store: adapter, openIds: new Set([mainProject.id]),
				preferences: { limitProjects: true, maximumProjects: 1 },
				acquire: createFencedProjectLockAcquisition(async projectId => localProjectLease(projectId), adapter),
			});
			assert.equal(changed, true, 'managed desktop pruning must delete eligible native copies');
			for (const project of closed) assert.equal(await connection.readProjectBundle(project.id), null);
			assert.ok(await connection.readProjectBundle(mainProject.id));
		});

		await context.test('native temporary retention preserves a project deleted and recreated while it acquires a lock', async () => {
			const project = createSoundscaperProject({ id: 'temporary-recreated', title: SHORT_TITLE });
			assert.deepEqual(await adapter.createProjectIfAbsent(project), project);
			const before = await connection.readProjectBundle(project.id);
			assert.ok(before);
			const openIds = new Set((await adapter.listProjects()).filter(row => row.id !== project.id).map(row => row.id));
			const peer = native.openSession(handshake);
			try {
				const changed = await pruneTemporaryProjects({ store: adapter, openIds,
					preferences: { limitProjects: true, maximumProjects: openIds.size },
					acquire: createFencedProjectLockAcquisition(async projectId => {
						assert.equal(projectId, project.id);
						const deleted = await peer.deleteProject({ projectId, expectedMetadataRevision: before.metadataRevision,
							expectedProject: { projectRevision: before.project.projectRevision, projectSha256: before.project.sha256 } });
						await publishPeerProject(peer, 'cafe', { ...project, revision: 1 }, deleted.metadataRevision);
						return localProjectLease(projectId);
					}, adapter),
				});
				assert.equal(changed, false);
				const replacement = await peer.readProjectBundle(project.id);
				assert.ok(replacement);
				assert.notEqual(replacement.project.id, before.project.id);
				assert.equal(replacement.project.projectRevision, 1);
				assert.equal(replacement.metadataRevision, before.metadataRevision + 2);
			} finally { await peer.close(); }
		});

		await context.test('native temporary retention stops acquiring locks after a late catalog change', async () => {
			const closed = ['retention-first', 'retention-second'].map(id => createSoundscaperProject({ id }));
			for (const project of closed) await adapter.createProjectIfAbsent(project);
			const rows = await adapter.listProjects();
			const openIds = new Set(rows.filter(row => !closed.some(project => project.id === row.id)).map(row => row.id));
			const peer = native.openSession(handshake);
			try {
				const before = await peer.listProjects();
				const peerProject = createSoundscaperProject({ id: 'retention-peer' });
				beforeNativeDelete = () => publishPeerProject(peer, 'feed', peerProject, before.metadataRevision);
				const locks: string[] = [];
				const changed = await pruneTemporaryProjects({ store: adapter, openIds,
					preferences: { limitProjects: true, maximumProjects: openIds.size },
					acquire: createFencedProjectLockAcquisition(async projectId => {
						locks.push(projectId);
						return localProjectLease(projectId);
					}, adapter),
				});
				assert.equal(changed, false);
				assert.equal(locks.length, 1);
				for (const project of closed) assert.ok(await peer.readProjectBundle(project.id));
				assert.equal((await peer.readProjectBundle(peerProject.id))?.metadataRevision, before.metadataRevision + 1);
			} finally {
				beforeNativeDelete = undefined;
				await peer.close();
			}
		});

		for (const [label, title, prefix] of [['long', LONG_TITLE, PREFIX], ['short', SHORT_TITLE, SHORT_TITLE]] as const) {
			await context.test(`managed recovery publishes a copy with a ${label} title`, async scenario => {
				const pcm = Float32Array.of(0.125, -0, -0.5, 0.375);
				const source = createAudioSource({ id: `${label}-dialogue`, frameCount: pcm.length, channelCount: 1 });
				const clip = createAudioClip({ id: `${label}-opening`, sourceId: source.id, durationFrames: pcm.length });
				const authored = createSoundscaperProject({ id: `managed-${label}`, title, sources: [source], clips: [clip],
					tracks: [createAudioTrack({ id: 'dialogue', clipIds: [clip.id] })] });
				const original = createSoundscaperProject({ ...authored,
					metadata: { ...authored.metadata, comments: 'Session notes Ω 🎙 '.repeat(2_048) } });
				const writer = await store.beginSourceWrite(source.storageKey, source);
				await writer.write([pcm]);
				await writer.commit();
				assert.deepEqual(await adapter.createProjectIfAbsent(original), original);
				const recovery = createSoundscaperProjectRecoveryActions(adapter);
				const inspection = await recovery.inspect(original.id);
				assert.equal(inspection.title, title);
				const usable = inspection.candidates.findIndex(candidate => candidate.status === 'usable');
				assert.ok(usable >= 0);
				const clone = structuredClone;
				let repeatedClones = 0;
				const probe = scenario.mock.method(globalThis, 'structuredClone', (value: unknown, options?: StructuredSerializeOptions) => {
					if (value && typeof value === 'object' && 'id' in value && value.id === original.id) {
						const stack = new Error().stack;
						if (stack?.includes('at cloneSoundscaperProject') && stack.includes('at publishRecoveryCopy')) repeatedClones += 1;
					}
					return clone(value, options);
				});
				const { project: copy } = await recovery.recover(inspection, usable).finally(() => probe.mock.restore());
				assert.notEqual(copy.id, original.id);
				await assertPersistedTitle(copy, `${prefix} (recovered)`);
				assert.deepEqual(await adapter.loadProject(original.id), original);
				assert.deepEqual(copy.clips, original.clips);
				assert.deepEqual(copy.metadata, original.metadata);
				assertPcmChannelsEqual(await readCustodyPcm(store, source), [pcm], 'untouched dialogue PCM');
				scenario.diagnostic(`${repeatedClones} repeated project clones before managed recovery copies the document`);
				assert.equal(repeatedClones, 0);
			});

			await context.test(`archive recovery publishes a copy with a ${label} title`, async () => {
				const input = await archiveMissingAudio(title);
				const result = await createSoundscaperScapeNativeRuntime().importScapeProject(input, adapter, { recover: true });
				assert.ok(result.recoveryChanges?.length);
				const project = result.project;
				assert.ok(validateSoundscaperProject(project));
				assert.notEqual(project.id, 'archive-origin');
				await assertPersistedTitle(project, `${prefix} (recovered)`);
			});
		}

		const collisionPrefix = 'é'.repeat(509);
		const original = createSoundscaperProject({ id: 'maximum-title-collision', title: `${collisionPrefix}😀xy` });
		assert.equal(Buffer.byteLength(original.title), 1_024);
		const runtime = createSoundscaperScapeNativeRuntime();
		const { blob: archive } = await runtime.exportScapeProject(original, adapter);
		assert.ok(archive);
		const initial = await runtime.importScapeProject(archive, adapter, { recover: false, collision: 'copy' });
		assert.deepEqual(initial.project, original);
		await context.test('desktop opens a browser collision copy and retains its full archive title', async () => {
			const browser = createSoundscaperEphemeralProjectStore();
			try {
				await browser.saveProject(original);
				const browserCopy = await runtime.importScapeProject(archive, browser, { recover: false, collision: 'copy' });
				assert.equal(browserCopy.collision, 'copy');
				assert.equal(browserCopy.project.title, `${original.title} copy`);
				const { blob: browserArchive } = await runtime.exportScapeProject(browserCopy.project, browser);
				assert.ok(browserArchive);
				const opened = await runtime.importScapeProject(browserArchive, adapter, { recover: false });
				assert.deepEqual(opened.project, browserCopy.project);
				const bundle = await connection.readProjectBundle(browserCopy.project.id);
				assert.ok(bundle);
				assert.equal(bundle.project.name, `${collisionPrefix}…`);
				assert.deepEqual(JSON.parse(bundle.document) as unknown, browserCopy.project);
				const reopened = await runtime.importScapeProject(browserArchive, adapter, { recover: false, collision: 'reuse' });
				assert.deepEqual(reopened.project, browserCopy.project);
			} finally { await browser.close(); }
		});
		for (const copySuffix of [undefined, 'Kopie'] as const) {
			await context.test(`Scape collision Copy persists the ${copySuffix ? 'explicit' : 'default'} suffix at the UTF-8 limit`, async () => {
				const result = await runtime.importScapeProject(archive, adapter, { recover: false, collision: 'copy', copySuffix });
				const copy = result.project;
				assert.ok(validateSoundscaperProject(copy));
				assert.notEqual(copy.id, original.id);
				assert.equal(result.collision, 'copy');
				await assertPersistedTitle(copy, `${collisionPrefix} ${copySuffix ?? 'copy'}`);
				assert.deepEqual(await adapter.loadProject(original.id), original);
			});
		}

		await context.test('desktop Rename Project rejects an unsaveable title before editing history', async () => {
			const environment = await createSoundscaperEditorProjectEnvironment({ storeOptions: {
				indexedDB: createInstrumentedIndexedDB(), preferOpfs: false,
				storageManager: { estimate: async () => ({ usage: 0, quota: 1024 ** 3 }) },
			} });
			try {
				const controller = createSoundscaperAudioEditorController(environment);
				try {
					await controller.ready;
					await controller.actions.project.create({ title: SHORT_TITLE });
					const project = controller.project;
					assert.ok(validateSoundscaperProject(project));
					const history = controller.getSnapshot().history;
					await assert.rejects(controller.actions.project.rename(`${LONG_TITLE}é`), /1,024 UTF-8 bytes/u);
					assert.strictEqual(controller.project, project);
					assert.deepEqual(controller.getSnapshot().history, history);
					await controller.actions.project.rename(` ${LONG_TITLE} `);
					await controller.actions.project.save();
					const renamed = controller.project;
					assert.ok(validateSoundscaperProject(renamed));
					assert.equal(renamed.revision, project.revision + 1);
					await assertPersistedTitle(renamed, LONG_TITLE);
				} finally { await controller.dispose(); }
			} finally { await environment.close(); }
		});

		async function assertPersistedTitle(project: SoundscaperProject, expected: string) {
			assert.equal(project.title, expected);
			const bundle = await connection.readProjectBundle(project.id);
			assert.ok(bundle);
			assert.equal(bundle.project.name, expected);
			assert.deepEqual(JSON.parse(bundle.document) as unknown, project);
			assert.equal((await adapter.listProjects()).find(row => row.id === project.id)?.title, expected);
		}
	} finally {
		restoreSoundscaperProjectLibraryDesktop();
		restoreSoundscaperProjectRecoveryDesktop();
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

void test('browser Scape collision copies retain their full original title and suffix', async context => {
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => store.close());
	const original = createSoundscaperProject({ id: 'browser-collision-title', title: LONG_TITLE });
	const runtime = createSoundscaperScapeNativeRuntime();
	const { blob: archive } = await runtime.exportScapeProject(original, store);
	assert.ok(archive);
	await store.saveProject(original);
	const result = await runtime.importScapeProject(archive, store, { recover: false, collision: 'copy' });
	assert.notEqual(result.project.id, original.id);
	assert.equal(result.project.title, `${LONG_TITLE} copy`);
	assert.deepEqual(await store.loadProject(original.id), original);
	assert.deepEqual(await store.loadProject(result.project.id), result.project);
});

function localProjectLease(projectId: string) {
	return { projectId, readOnly: false, method: 'test', release() {} };
}

async function publishPeerProject(
	peer: ReturnType<SoundscaperDesktopProjectLibraryMain['openSession']>,
	operation: string, project: SoundscaperProject, expectedMetadataRevision: number,
) {
	const publicationId = operation.repeat(12);
	await peer.beginPublication({ publicationId, project, bodies: [], expectedMetadataRevision, expectedProject: null });
	await peer.finishPublication({ publicationId });
}

async function archiveMissingAudio(title: string) {
	const store = createSoundscaperEphemeralProjectStore();
	try {
		const source = createAudioSource({ id: 'voice', frameCount: 2, sampleRate: 48_000, channelCount: 1 });
		const clip = createAudioClip({ id: 'take', sourceId: source.id, durationFrames: 2 });
		const project = createSoundscaperProject({ id: 'archive-origin', title, sources: [source], clips: [clip],
			tracks: [createAudioTrack({ id: 'track', clipIds: [clip.id] })] });
		const writer = await store.beginSourceWrite(source.id, source);
		await writer.write([Float32Array.of(0.25, -0.5)]);
		await writer.commit();
		const exported = await createSoundscaperScapeNativeRuntime().exportScapeProject(project, store);
		assert.ok(exported.blob);
		const audio = exported.manifest.assets.find(asset => asset.sourceId === source.id);
		assert.ok(audio);
		const reader = new ZipReader(new BlobReader(exported.blob));
		const archive = new ZipWriter(new BlobWriter(), { level: 0 });
		try {
			for (const entry of await reader.getEntries()) {
				if (entry.directory || entry.filename === audio.entry) continue;
				await archive.add(entry.filename, new Uint8ArrayReader(await entry.getData(new Uint8ArrayWriter())));
			}
			return await archive.close();
		} finally { await reader.close(); }
	} finally { await store.close(); }
}
