/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createSoundscaperDesktopProjectLibraryHandshake } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { SoundscaperDesktopDeleteIntents } from '../src/soundscaper/desktop-project-library-delete-intents.ts';
import { connectSoundscaperDesktopProjectLibraryRenderer, SoundscaperDesktopProjectLibraryIndeterminateError,
	type SoundscaperDesktopProjectLibraryShadowStore } from
	'../src/soundscaper/desktop-project-library-renderer.ts';
import { validateSoundscaperDesktopBundle } from '../src/soundscaper/desktop-project-library-renderer-contract.ts';
import { SoundscaperDesktopWitnessLedger } from '../src/soundscaper/desktop-project-library-renderer-lifecycle.ts';
import { createSoundscaperProject, type SoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { SOUNDSCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/soundscaper/editor-project-runtime-profile.ts';
import { createSoundscaperProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
import { LOST_REPLY, soundscaperBridge, type ReplyFaults } from './helpers/soundscaper-desktop-library-bridge.ts';

void test('desktop startup rereads a project recreated after observing a pending delete', async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-recreated-delete-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'recreated-delete' },
		onLeaseLost: () => undefined, testControl: null,
	}).catch(async (error: unknown) => { await rm(appDataPath, { recursive: true, force: true }); throw error; });
	const session = main.openSession(handshake);
	const competitor = main.openSession(handshake);
	context.after(async () => {
		try { await Promise.all([session.close(), competitor.close()]); } finally {
			try { await main.close(); } finally { await rm(appDataPath, { recursive: true, force: true }); }
		}
	});
	const store = createSoundscaperProjectStore({ indexedDB: createInstrumentedIndexedDB(), preferOpfs: false,
		storageManager: { estimate: async () => ({ usage: 0, quota: 1024 ** 3 }),
			persisted: async () => true, persist: async () => true } as unknown as StorageManager,
	});
	context.after(async () => { await store.close(); });
	await store.ready();
	const pcm = Float32Array.of(0.125, -0, -0.5, 0.75);
	const source = createAudioSource({ id: 'retained-local-audio', sampleRate: 48_000, frameCount: pcm.length, channelCount: 1 });
	const writer = await store.beginSourceWrite(source.storageKey, source);
	await writer.write([pcm]);
	await writer.commit();
	const clip = createAudioClip({ id: 'retained-local-clip', sourceId: source.id, durationFrames: pcm.length });
	const track = createAudioTrack({ id: 'retained-audio-track', clipIds: [clip.id] });
	const project = createSoundscaperProject({ id: 'recreated-after-delete', sources: [source], clips: [clip], tracks: [track] });
	await store.saveProject(project);
	const original = await publish(project, 0);
	const ledger = new SoundscaperDesktopWitnessLedger(PROFILE);
	ledger.rememberCurrent(validateSoundscaperDesktopBundle(PROFILE, original, project.id));
	const intents = new SoundscaperDesktopDeleteIntents(store.settingsRepository);
	const old = ledger.takeCurrent(project.id);
	const intent = await intents.create(old);
	const deleted = await session.deleteProject({ projectId: project.id, expectedMetadataRevision: old.expectedMetadataRevision,
		expectedProject: old.expectedProject });
	assert.equal(await session.readProjectBundle(project.id), null);
	assert.deepEqual(await intents.list(), [intent]);
	assert.deepEqual(await store.loadProject(project.id), project);

	// Retire the earlier native publication record so Main can assign this ID to a new entry.
	const independent = createSoundscaperProject({ id: 'independent-publication-history' });
	const history = await publishHistory(0, deleted.metadataRevision);
	const previous = Object.getOwnPropertyDescriptor(globalThis, 'soundscaperProjectLibraryDesktop');
	context.after(() => {
		if (previous) Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', previous);
		else Reflect.deleteProperty(globalThis, 'soundscaperProjectLibraryDesktop');
	});
	let reads = 0;
	Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', {
		configurable: true, enumerable: true, value: Object.freeze({ v1: Object.freeze({
			...soundscaperBridge(main, session, handshake, {}),
			async readProjectBundle(request: unknown) {
				const observed = await session.readProjectBundle(request);
				if (request === project.id && ++reads === 1) {
					assert.equal(observed, null);
					await publish(project, history.metadataRevision, null, competitor);
				}
				return observed;
			},
		}) }),
	});
	const renderer = await connectSoundscaperDesktopProjectLibraryRenderer(PROFILE,
		{ store: store as unknown as SoundscaperDesktopProjectLibraryShadowStore });
	assert.ok(renderer);
	assert.equal(reads, 2);
	assert.deepEqual(await intents.list(), []);
	const replacement = await session.readProjectBundle(project.id);
	assert.ok(replacement);
	assert.notEqual(replacement.project.id, original.project.id);
	assert.equal(replacement.document, original.document);
	assert.deepEqual(await renderer.readProject(project.id), project);
	const replayed: Float32Array[] = [];
	for await (const chunk of store.readSourceChunks(source.storageKey)) replayed.push(...chunk.channels);
	assert.deepEqual(replayed, [pcm]);
	assert.equal((await session.readProjectBundle(independent.id))?.project.projectRevision, 31);
	await context.test('an authenticated bundle older than the catalog cannot retire the intent', async () => {
		assert.deepEqual(await intents.create(old), intent);
		let staleReads = 0;
		Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', {
			configurable: true, enumerable: true, value: Object.freeze({ v1: Object.freeze({
				...soundscaperBridge(main, session, handshake, {}),
				readProjectBundle: async () => ++staleReads === 1 ? null : original,
			}) }),
		});
		await assert.rejects(connectSoundscaperDesktopProjectLibraryRenderer(PROFILE,
			{ store: store as unknown as SoundscaperDesktopProjectLibraryShadowStore }), /predates its catalog entry/u);
		assert.equal(staleReads, 2);
		assert.deepEqual(await intents.list(), [intent]);
		assert.deepEqual(await store.loadProject(project.id), project);
		assert.deepEqual(await session.readProjectBundle(project.id), replacement);
	});

	await context.test('a recreated entry cannot settle a live delete whose acknowledgement was lost', async () => {
		await intents.remove(intent);
		const faults: ReplyFaults = {};
		const options = { store: store as unknown as SoundscaperDesktopProjectLibraryShadowStore };
		Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', {
			configurable: true, enumerable: true, value: Object.freeze({ v1: soundscaperBridge(main, session, handshake, faults) }),
		});
		const live = await connectSoundscaperDesktopProjectLibraryRenderer(PROFILE, options);
		assert.ok(live);
		assert.deepEqual(await live.readProject(project.id), project);
		faults.deleteProject = { when: 'after', interleave: async () => {
			assert.equal(await session.readProjectBundle(project.id), null);
			const catalog = await session.listProjects();
			const advanced = await publishHistory(32, catalog.metadataRevision, history.expectedProject);
			await publish(project, advanced.metadataRevision, null, competitor);
		} };
		await assert.rejects(live.deleteProject(project.id), error =>
			error instanceof SoundscaperDesktopProjectLibraryIndeterminateError && error.operation === 'delete'
			&& error.projectId === project.id && error.cause instanceof AggregateError && error.cause.errors[0] === LOST_REPLY);
		const successor = await session.readProjectBundle(project.id);
		assert.ok(successor);
		assert.notEqual(successor.project.id, replacement.project.id);
		assert.deepEqual([successor.document, successor.project.sha256], [replacement.document, replacement.project.sha256]);
		const unsettled = await intents.list();
		assert.equal(unsettled.length, 1);
		assert.equal(unsettled[0]?.metadataRevision, replacement.metadataRevision);
		assert.deepEqual(await store.loadProject(project.id), project);

		const reopened = await connectSoundscaperDesktopProjectLibraryRenderer(PROFILE, options);
		assert.ok(reopened);
		assert.deepEqual(await reopened.readProject(project.id), project);
		assert.deepEqual(await session.readProjectBundle(project.id), successor);
		assert.deepEqual(await intents.list(), []);
		const retained: Float32Array[] = [];
		for await (const chunk of store.readSourceChunks(source.storageKey)) retained.push(...chunk.channels);
		assert.deepEqual(retained, [pcm]);
	});

	async function publishHistory(from: number, metadataRevision: number,
		expectedProject: Readonly<{ projectRevision: number; projectSha256: string }> | null = null) {
		for (let revision = from; revision < from + 32; revision += 1) {
			const result = await publish({ ...independent, revision }, metadataRevision, expectedProject);
			metadataRevision = result.metadataRevision;
			expectedProject = { projectRevision: result.project.projectRevision, projectSha256: result.project.sha256 };
		}
		return { metadataRevision, expectedProject };
	}

	async function publish(project: SoundscaperProject, expectedMetadataRevision: number,
		expectedProject: Readonly<{ projectRevision: number; projectSha256: string }> | null = null, connection = session) {
		const publicationId = randomBytes(24).toString('hex');
		await connection.beginPublication({ publicationId, expectedMetadataRevision, expectedProject, project, bodies: [] });
		return await connection.finishPublication({ publicationId });
	}
});
