/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createSoundscaperDesktopProjectLibraryHandshake } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { SOUNDSCAPER_DESKTOP_DELETE_INTENT_SETTING_PREFIX } from '../src/soundscaper/desktop-project-library-delete-intents.ts';
import { snapshotSoundscaperDesktopProject } from '../src/soundscaper/desktop-project-library-renderer-contract.ts';
import {
	connectSoundscaperDesktopProjectLibraryRenderer,
	SoundscaperDesktopProjectLibraryCommittedError,
	type SoundscaperDesktopProjectLibraryShadowStore,
} from '../src/soundscaper/desktop-project-library-renderer.ts';
import { createSoundscaperDesktopProjectStoreAdapter } from '../src/soundscaper/desktop-project-library-store-adapter.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { SoundscaperProjectRepository } from '../src/soundscaper/editor-project-repository.ts';
import { SOUNDSCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/soundscaper/editor-project-runtime-profile.ts';
import { createSoundscaperEphemeralProjectStore, createSoundscaperProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
import { soundscaperBridge } from './helpers/soundscaper-desktop-library-bridge.ts';

test('desktop keeps an exact native document and its compact storage shadow in agreement', async context => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-shadow-compaction-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath: root, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-shadow-compaction' },
		onLeaseLost: () => undefined, testControl: null,
	}).catch(async (error: unknown) => {
		await rm(root, { recursive: true, force: true });
		throw error;
	});
	context.after(async () => {
		try { await main.close(); }
		finally { await rm(root, { recursive: true, force: true }); }
	});
	const session = main.openSession(handshake);
	const store = createSoundscaperProjectStore({
		indexedDB: createInstrumentedIndexedDB(), preferOpfs: false,
		storageManager: { estimate: async () => ({ usage: 0, quota: 1024 ** 3 }),
			persisted: async () => true, persist: async () => true } as unknown as StorageManager,
	});
	const sourceStore = createSoundscaperEphemeralProjectStore();
	context.after(async () => {
		try { await store.close(); }
		finally { await sourceStore.close(); }
	});
	await store.ready();
	const repository = store.projectRepository;
	assert.ok(repository instanceof SoundscaperProjectRepository);
	const previous = Object.getOwnPropertyDescriptor(globalThis, 'soundscaperProjectLibraryDesktop');
	context.after(() => {
		if (previous) Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', previous);
		else Reflect.deleteProperty(globalThis, 'soundscaperProjectLibraryDesktop');
	});
	Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', {
		configurable: true, enumerable: true, value: Object.freeze({ v1: soundscaperBridge(main, session, handshake, {}) }),
	});
	const connect = () => connectSoundscaperDesktopProjectLibraryRenderer(PROFILE,
		{ store: store as unknown as SoundscaperDesktopProjectLibraryShadowStore });
	const renderer = await connect();
	assert.ok(renderer);
	const adapter = createSoundscaperDesktopProjectStoreAdapter(PROFILE, { localStore: store, desktopProjectLibrary: renderer });
	const runtime = createSoundscaperScapeNativeRuntime();
	const pcm = Float32Array.of(0.25, -0.5);

	async function portableProject(id: string, binClip: boolean, comments?: string) {
		const project = createSourceProject(id, binClip, comments);
		for (const source of project.sources) {
			const writer = await sourceStore.beginSourceWrite(String(source.id), source);
			await writer.write([pcm]);
			await writer.commit();
		}
		const archive = await runtime.exportScapeProject(project, sourceStore);
		assert.ok(archive.blob);
		assert.equal(archive.manifest.assets.length, 2);
		const result = await runtime.importScapeProject(archive.blob, adapter, { recover: false, collision: 'copy' });
		assert.ok(validateSoundscaperProject(result.project));
		return result.project;
	}

	async function loadShadow(projectId: string) {
		const project = await store.loadProject(projectId);
		assert.ok(validateSoundscaperProject(project));
		return project;
	}

	await context.test('File Open keeps archive source metadata without cloning the newly decoded native document', async child => {
		const opened = await portableProject('archive-unused-source', false, '卓音é'.repeat(46_592));
		assert.equal(opened.sources.length, 2);
		assert.equal((await loadShadow(opened.id)).sources.length, 1);
		let decodedClones = 0;
		const clone = globalThis.structuredClone;
		const copies = child.mock.method(globalThis, 'structuredClone', function (value: unknown, options?: StructuredSerializeOptions): unknown {
			if (value !== null && typeof value === 'object' && 'id' in value && value.id === opened.id
				&& new Error().stack?.includes('validateSoundscaperDesktopBundle')) decodedClones++;
			return clone(value, options);
		});
		try {
			const first = await renderer.readProject(opened.id);
			assert.deepEqual(first, opened);
			assert.ok(first && Reflect.set(first.metadata, 'comments', 'Edit the returned draft'));
			assert.deepEqual(await adapter.loadProject(opened.id), opened);
		} finally { copies.mock.restore(); }
		assert.equal(decodedClones, 0);
		const native = await session.readProjectBundle(opened.id);
		assert.ok(native);
		child.diagnostic(`Reopened two exact ${String(native.project.byteLength)}-byte documents`);
		assert.deepEqual(JSON.parse(native.document) as unknown, opened);
		const pcmChunks = [];
		for await (const chunk of adapter.readSourceChunks(String(opened.sources[0]?.storageKey))) pcmChunks.push(chunk.channels);
		assert.deepEqual(pcmChunks, [[pcm]]);
	});

	await context.test('removing the only bin use of a source permits a normal fenced Save', async child => {
		const opened = await portableProject('remove-bin-source', true, '音é'.repeat(262_144));
		assert.equal((await loadShadow(opened.id)).sources.length, 2);
		const binClip = opened.projectBin.clips[0];
		assert.ok(binClip);
		const edited = applySoundscaperProjectCommand(opened, { type: 'project-bin/remove', clipId: binClip.id });
		assert.equal(edited.projectBin.clips.length, 0);
		assert.equal(edited.sources.length, 2);
		const token = await adapter.claimProjectWriteFence(opened.id);
		const stringified = child.mock.method(JSON, 'stringify');
		try { assert.deepEqual(await adapter.saveProjectIfCurrentWithWriteFence(opened, edited, token), edited); }
		finally { stringified.mock.restore(); }
		const native = await session.readProjectBundle(opened.id);
		assert.ok(native);
		assert.equal(native.document, JSON.stringify(edited));
		assert.equal((await loadShadow(opened.id)).sources.length, 1);
		assert.deepEqual(await adapter.loadProject(opened.id), edited);
		const live = opened.sources[0];
		assert.ok(live);
		const retainedPcm: Float32Array[] = [];
		for await (const chunk of adapter.readSourceChunks(live.storageKey)) retainedPcm.push(...chunk.channels);
		assert.deepEqual(retainedPcm, [pcm]);
		const sameRevisionChange = { ...edited, metadata: { ...edited.metadata, comments: '音ê'.repeat(262_144) } };
		assert.equal(Buffer.byteLength(JSON.stringify(sameRevisionChange)), native.project.byteLength);
		assert.equal(await adapter.saveProjectIfCurrentWithWriteFence(sameRevisionChange, sameRevisionChange, token), null);
		assert.deepEqual(await session.readProjectBundle(opened.id), native);
		assert.equal(stringified.mock.calls.filter(({ arguments: [value] }) => value !== null && typeof value === 'object'
			&& Object.getPrototypeOf(value) === null && 'id' in value && value.id === opened.id).length, 3);
	});

	await context.test('older exact native rows can reopen, save, and settle their compact delete after interruption', async child => {
		const legacy = createSourceProject('existing-native-source-catalog', false);
		const publicationId = 'c'.repeat(48);
		await session.beginPublication({
			publicationId, expectedMetadataRevision: (await session.listProjects()).metadataRevision,
			expectedProject: null, project: legacy, bodies: [],
		});
		const originalBundle = await session.finishPublication({ publicationId });
		const shadow = await repository.createForScapeImportIfAbsent(legacy);
		assert.ok(shadow && validateSoundscaperProject(shadow));
		assert.equal(shadow.sources.length, 1);
		assert.notEqual(snapshotSoundscaperDesktopProject(PROFILE, shadow).sha256, originalBundle.project.sha256);
		assert.deepEqual(await adapter.loadProject(legacy.id), legacy);

		const updated = { ...legacy, title: 'Edited legacy catalog', revision: legacy.revision + 1 };
		const token = await adapter.claimProjectWriteFence(legacy.id);
		assert.equal(await adapter.saveProjectIfCurrentWithWriteFence(shadow, updated, token), null);
		assert.deepEqual(await session.readProjectBundle(legacy.id), originalBundle);
		assert.deepEqual(await adapter.saveProjectIfCurrentWithWriteFence(legacy, updated, token), updated);
		const exactShadow = await loadShadow(legacy.id);
		const native = await session.readProjectBundle(legacy.id);
		assert.ok(native);
		assert.deepEqual(JSON.parse(native.document) as unknown, updated);

		const revisions = await repository.listRevisions(legacy.id);
		await repository.restore(legacy.id, { current: { ...exactShadow, title: 'Divergent local title' }, revisions });
		try {
			await assert.rejects(adapter.saveProject({ ...updated, revision: updated.revision + 1 }),
				/shadow failed the desktop publication compare-and-swap/u);
			await assert.rejects(adapter.loadProject(legacy.id), /strictly higher V21 shadow revision/u);
			assert.deepEqual(await session.readProjectBundle(legacy.id), native);
		} finally { await repository.restore(legacy.id, { current: exactShadow, revisions }); }
		assert.deepEqual(await adapter.loadProject(legacy.id), updated);

		const localDelete = child.mock.method(repository, 'deleteExact', async (): Promise<boolean> => {
			throw new Error('Interrupted compact shadow cleanup');
		});
		try {
			await assert.rejects(renderer.deleteProject(legacy.id), SoundscaperDesktopProjectLibraryCommittedError);
		} finally { localDelete.mock.restore(); }
		assert.equal(await session.readProjectBundle(legacy.id), null);
		assert.deepEqual(await store.loadProject(legacy.id), exactShadow);
		const pending = await store.settingsRepository.listByPrefix(SOUNDSCAPER_DESKTOP_DELETE_INTENT_SETTING_PREFIX);
		assert.equal(pending.length, 1);
		assert.equal((pending[0]?.value as { projectSha256: string }).projectSha256,
			snapshotSoundscaperDesktopProject(PROFILE, exactShadow).sha256);
		const replacement = { ...exactShadow, title: 'Replacement during restart' };
		await repository.restore(legacy.id, { current: replacement, revisions });
		await assert.rejects(connect(), /pending desktop +delete shadow changed/u);
		assert.deepEqual(await store.loadProject(legacy.id), replacement);
		assert.deepEqual(await store.settingsRepository.listByPrefix(SOUNDSCAPER_DESKTOP_DELETE_INTENT_SETTING_PREFIX), pending);
		await repository.restore(legacy.id, { current: exactShadow, revisions });
		assert.ok(await connect());
		assert.equal(await store.loadProject(legacy.id), null);
		assert.deepEqual(await store.settingsRepository.listByPrefix(SOUNDSCAPER_DESKTOP_DELETE_INTENT_SETTING_PREFIX), []);
	});
});

function createSourceProject(id: string, binClip: boolean, comments?: string) {
	const source = (suffix: string) => createAudioSource({ id: `${id}-${suffix}`, frameCount: 2, sampleRate: 48_000, channelCount: 1 });
	const live = source('live');
	const unused = source('draft');
	const clip = createAudioClip({ id: 'authored-clip', sourceId: live.id, durationFrames: 2 });
	return createSoundscaperProject({
		id, title: 'Draft recording', sources: [live, unused], clips: [clip],
		...(comments === undefined ? {} : { metadata: { comments } }),
		tracks: [createAudioTrack({ id: 'dialogue', clipIds: [clip.id] })],
		projectBin: { clips: binClip ? [createAudioClip({ id: 'bin-clip', sourceId: unused.id, durationFrames: 2 })] : [] },
	});
}
