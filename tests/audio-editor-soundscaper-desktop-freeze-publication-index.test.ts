/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createSoundscaperDesktopProjectLibraryHandshake } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import {
	connectSoundscaperDesktopProjectLibraryRenderer, type SoundscaperDesktopProjectLibraryShadowStore,
} from '../src/soundscaper/desktop-project-library-renderer.ts';
import { validateSoundscaperDesktopBundle } from '../src/soundscaper/desktop-project-library-renderer-contract.ts';
import { createSoundscaperDesktopProjectStoreAdapter } from '../src/soundscaper/desktop-project-library-store-adapter.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { SoundscaperProjectRepository } from '../src/soundscaper/editor-project-repository.ts';
import { SOUNDSCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/soundscaper/editor-project-runtime-profile.ts';
import { createSoundscaperProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
import { soundscaperBridge } from './helpers/soundscaper-desktop-library-bridge.ts';
import { captureTestProperty } from './helpers/test-property-override.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

test('one desktop publication streams all admitted Freeze bodies from its existing source index', async context => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-freeze-publication-index-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath: root, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-freeze-index' },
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
	context.after(() => store.close());
	await store.ready();
	const { pcm, bytes, project } = frozenProject();
	const nativeSources = project.sources.slice(0, 25);
	for (const source of nativeSources) {
		const writer = await store.beginSourceWrite(String(source.storageKey), {
			name: source.name, mimeType: 'audio/wav', sampleRate: 48_000, channelCount: 1, chunkFrames: pcm.length,
		});
		await writer.write([pcm]);
		await writer.commit();
	}

	const mutableInput = structuredClone(project);
	const requiredBodies: number[] = [];
	let streaming = false;
	let chunkWrites = 0;
	const restoreSoundscaperProjectLibraryDesktop = captureTestProperty(globalThis, 'soundscaperProjectLibraryDesktop');
	context.after(restoreSoundscaperProjectLibraryDesktop);
	Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', {
		configurable: true, enumerable: true, value: Object.freeze({ v1: Object.freeze({
			...soundscaperBridge(main, session, handshake, {}),
			async beginPublication(request: unknown) {
				const result = await session.beginPublication(request);
				requiredBodies.push(result.requiredBodyIndexes.length);
				streaming = true;
				Object.assign(mutableInput.sources[1]!, { storageKey: 'mutated-by-caller' });
				return result;
			},
			writePublicationChunk(request: unknown) {
				chunkWrites++;
				return session.writePublicationChunk(request);
			},
			finishPublication(request: unknown) {
				streaming = false;
				return session.finishPublication(request);
			},
		}) }),
	});
	const renderer = await connectSoundscaperDesktopProjectLibraryRenderer(PROFILE,
		{ store: store as unknown as SoundscaperDesktopProjectLibraryShadowStore });
	assert.ok(renderer);
	const adapter = createSoundscaperDesktopProjectStoreAdapter(PROFILE, { localStore: store, desktopProjectLibrary: renderer });

	const projectCopies: number[] = [];
	const copyProject = globalThis.structuredClone;
	const observeSave = async <Result>(save: () => PromiseLike<Result>): Promise<Result> => {
		let copies = 0;
		const observed = context.mock.method(globalThis, 'structuredClone', function trackProjectCopies<Value>(
			value: Value, options?: Parameters<typeof copyProject>[1],
		) {
			if (value && typeof value === 'object' && 'id' in value && value.id === project.id
				&& 'sources' in value && Array.isArray(value.sources) && value.sources.length === project.sources.length) copies += 1;
			return copyProject(value, options);
		});
		try { return await save(); }
		finally { observed.mock.restore(); projectCopies.push(copies); }
	};
	const marker = 'bin-source-767';
	const descriptor = Object.getOwnPropertyDescriptor(Map.prototype, 'set')!;
	const set = Map.prototype.set;
	let indexesDuringUpload = 0;
	let wholePacketViews = 0;
	let flatMappedTracks = 0;
	const flatMap = Array.prototype.flatMap;
	const flatMapDescriptor = Object.getOwnPropertyDescriptor(Array.prototype, 'flatMap')!;
	Object.defineProperty(Array.prototype, 'flatMap', { ...flatMapDescriptor,
		value(this: readonly unknown[], ...args: unknown[]) {
			const first = this[0];
			if (first && typeof first === 'object' && 'id' in first && first.id === project.tracks[0]?.id
				&& new Error().stack?.includes('at soundscaperDesktopFreezeBodiesFromSnapshot')) flatMappedTracks += this.length;
			return Reflect.apply(flatMap, this, args) as unknown;
		},
	});
	Object.defineProperty(Map.prototype, 'set', { ...descriptor, value: function observedSet(this: Map<unknown, unknown>, key: unknown, value: unknown) {
		if (streaming && key === marker && value !== null && typeof value === 'object'
			&& (value as { storageKey?: unknown }).storageKey === marker) indexesDuringUpload++;
		return set.call(this, key, value);
	} });
	try {
		const subarray = Uint8Array.prototype.subarray;
		const views = context.mock.method(Uint8Array.prototype, 'subarray', function (this: Uint8Array, start?: number, end?: number) {
			if (streaming && start === 0 && end === this.byteLength && new Error().stack?.includes('streamFreezeBody')) wholePacketViews++;
			return subarray.call(this, start, end);
		});
		try { assert.deepEqual(await observeSave(() => adapter.createScapeProjectIfAbsent(mutableInput)), project); }
		finally { views.mock.restore(); }
		assert.deepEqual(requiredBodies, [24]);
		assert.equal(chunkWrites, 48);
		const visible = await session.readProjectBundle(project.id);
		assert.ok(visible);
		assert.equal(visible.bodies.length, 24);
		for (const body of visible.bodies) assert.deepEqual(await session.readBodyChunk({
			projectId: project.id, metadataRevision: visible.metadataRevision, projectRevision: visible.project.projectRevision,
			projectSha256: visible.project.sha256, body, offset: 0, length: bytes.byteLength,
		}), bytes);
		assert.equal(wholePacketViews, 0);

		const edited = { ...project, revision: project.revision + 1, title: 'Edited title only' };
		assert.deepEqual(await observeSave(() => adapter.saveProjectIfCurrent(project, edited)), edited);
		assert.deepEqual(requiredBodies, [24, 0]);
		assert.equal(chunkWrites, 48);
		const saved = await session.readProjectBundle(project.id);
		assert.ok(saved);
		assert.deepEqual(JSON.parse(saved.document) as unknown, edited);
		assert.equal(indexesDuringUpload, 0, 'every admitted Freeze reuses the already indexed source inventory');
		assert.equal(flatMappedTracks, 0, 'body planning collects bindings without per-track intermediate arrays');
		context.diagnostic(`Complete project clones during Create and Save: ${projectCopies.join(', ')}`);
		assert.ok(projectCopies[0]! <= 9 && projectCopies[1]! <= 30,
			'Freeze planning uses the exact project already detached by publication admission');

		await context.test('warm desktop Reopen uses the already compared shadow while retaining independent refusal', async child => {
			const shadow = await store.loadProject(edited.id);
			assert.deepEqual(shadow, edited);
			assert.ok(shadow);
			const repository = store.projectRepository;
			assert.ok(repository instanceof SoundscaperProjectRepository);
			const saves = child.mock.method(repository, 'saveIfCurrent');
			const reads = child.mock.method(store, 'readSourceChunks');
			const serializations = child.mock.method(JSON, 'stringify');
			const loadedShadows = new WeakSet<object>();
			const detachedShadows = new WeakSet<object>();
			const load = store.loadProject.bind(store);
			const loads = child.mock.method(store, 'loadProject', async (...args: Parameters<typeof load>) => {
				const value = await load(...args);
				if (args[0] === edited.id && value !== null && typeof value === 'object') loadedShadows.add(value);
				return value;
			});
			const clone = globalThis.structuredClone;
			let shadowCopies = 0;
			const copies = child.mock.method(globalThis, 'structuredClone', function countDetachedShadowCopies<Value>(
				value: Value, options?: Parameters<typeof clone>[1],
			) {
				const result = clone(value, options);
				if (value !== null && typeof value === 'object') {
					if (detachedShadows.has(value)) shadowCopies += 1;
					if (loadedShadows.has(value) && result !== null && typeof result === 'object') detachedShadows.add(result);
				}
				return result;
			});
			try {
				for (let open = 0; open < 2; open++) assert.deepEqual(await renderer.readProject(edited.id), edited);
			} finally {
				copies.mock.restore();
				loads.mock.restore();
				reads.mock.restore();
				saves.mock.restore();
				serializations.mock.restore();
			}
			assert.equal(shadowCopies, 0);
			assert.equal(reads.mock.callCount(), 2 * saved.bodies.length);
			assert.equal(saves.mock.callCount(), 0);
			assert.equal(serializations.mock.calls.filter(({ arguments: [value] }) => value !== null
				&& typeof value === 'object' && 'kind' in value && value.kind === 'audio-freeze').length, 0);
			const revisions = await repository.listRevisions(edited.id);
			const conflicting = { ...shadow, title: 'Conflicting local revision' };
			await repository.restore(edited.id, { current: conflicting, revisions });
			try {
				for (let open = 0; open < 2; open++) await assert.rejects(renderer.readProject(edited.id), /strictly higher V21 shadow revision/u);
				assert.deepEqual(await store.loadProject(edited.id), conflicting);
				assert.deepEqual(await session.readProjectBundle(edited.id), saved);
			} finally { await repository.restore(edited.id, { current: shadow, revisions }); }
			assert.deepEqual(await renderer.readProject(edited.id), edited);
			assert.deepEqual(await session.readBodyChunk({
				projectId: edited.id, metadataRevision: saved.metadataRevision, projectRevision: saved.project.projectRevision,
				projectSha256: saved.project.sha256, body: saved.bodies[0], offset: 0, length: bytes.byteLength,
			}), bytes);
		});
		await context.test('renderer bundle admission refuses each changed Freeze descriptor field', () => {
			const [body, ...remaining] = saved.bodies;
			assert.ok(body);
			for (const change of [{ kind: 'other' }, { encoding: 'other' }, { mimeType: 'audio/wav' },
				{ sourceId: 'other-source' }, { storageKey: 'other-storage' }, { bindingId: `f${'0'.repeat(64)}` },
				{ byteLength: body.byteLength + 1 }, { sha256: '0'.repeat(64) }]) {
				assert.throws(() => validateSoundscaperDesktopBundle(PROFILE, { ...saved, bodies: [{ ...body, ...change }, ...remaining] }, edited.id),
					/freeze body (?:identity is invalid|set is incomplete or changed)/u);
			}
		});
	} finally {
		Object.defineProperty(Array.prototype, 'flatMap', flatMapDescriptor);
		Object.defineProperty(Map.prototype, 'set', descriptor);
	}
});

function frozenProject() {
	const pcm = createFixtureSamples(4_096, (index) => index === 0 ? -0 : (index % 127 - 63) / 128);
	const bytes = new Uint8Array(4 + pcm.byteLength);
	const encoded = new DataView(bytes.buffer);
	encoded.setUint32(0, pcm.length, true);
	pcm.forEach((value, frame) => { encoded.setFloat32(4 + frame * Float32Array.BYTES_PER_ELEMENT, value, true); });
	const sha256 = createHash('sha256').update(bytes).digest('hex');
	const source = (id: string, storageKey = id) => createAudioSource({
		id, storageKey, name: id, frameCount: pcm.length, channelCount: 1, sampleRate: 48_000, originalSampleRate: 48_000,
		chunkFrames: pcm.length, mimeType: 'audio/wav', sampleFormat: 'float32', contentSha256: sha256,
	});
	const live = source('live-input');
	const freezes = createFixtureArray(24, (index) => {
		const frozen = source(`frozen-${String(index)}`, `derived:frozen-${String(index)}`);
		const clip = createAudioClip({ id: `clip-${String(index)}`, sourceId: live.id, durationFrames: pcm.length });
		const track = createAudioTrack({
			id: `track-${String(index)}`, clipIds: [clip.id], audioFreeze: {
				schemaVersion: 1, derivedSourceId: frozen.id, inputDigestSha256: sha256,
				rackDigestSha256: sha256, automationDigestSha256: sha256, freshnessDigestSha256: sha256,
				renderStartFrame: 0, renderFrameCount: pcm.length, capturePosition: 'post-insert-pre-strip',
			},
		});
		return { frozen, track, clip };
	});
	const binSources = createFixtureArray(768, (index) => source(`bin-source-${String(index)}`));
	const project = createSoundscaperProject({
		id: 'native-frozen-publication-index', title: 'Many rendered tracks',
		sources: [live, ...freezes.map(({ frozen }) => frozen), ...binSources],
		clips: freezes.map(({ clip }) => clip), tracks: freezes.map(({ track }) => track),
		projectBin: { clips: binSources.map(({ id }, index) => createAudioClip({
			id: `bin-clip-${String(index)}`, sourceId: id, durationFrames: pcm.length,
		})) },
	});
	return { pcm, bytes, project };
}
