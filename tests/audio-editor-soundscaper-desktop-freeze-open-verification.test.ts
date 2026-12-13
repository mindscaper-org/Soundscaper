/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createSoundscaperDesktopProjectLibraryHandshake } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { normalizeAudioTrackFreezeV1 } from '../src/common/editor/audio-track-freeze-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { captureSessionSnapshot } from '../src/common/editor/session-snapshots.ts';
import { SOUNDSCAPER_DESKTOP_MAXIMUM_CHUNK_BYTES } from '../src/soundscaper/desktop-project-library-renderer-contract.ts';
import { connectSoundscaperDesktopProjectLibraryRenderer, type SoundscaperDesktopProjectLibraryShadowStore } from '../src/soundscaper/desktop-project-library-renderer.ts';
import { createSoundscaperDesktopProjectStoreAdapter } from '../src/soundscaper/desktop-project-library-store-adapter.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { SOUNDSCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/soundscaper/editor-project-runtime-profile.ts';
import { createSoundscaperProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
import { soundscaperBridge } from './helpers/soundscaper-desktop-library-bridge.ts';

const CHUNK_FRAMES = 16_384;
const CHUNK_COUNT = 32;
const FRAMES = CHUNK_FRAMES * CHUNK_COUNT;
const RATE = 48_000;

void test('warm desktop Open authenticates shared versioned Freeze PCM once without copying its planes', async context => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-open-frozen-pcm-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath: root, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-open-freeze' },
		onLeaseLost() {}, testControl: null,
	}).catch(async (error: unknown) => { await rm(root, { recursive: true, force: true }); throw error; });
	context.after(async () => { try { await main.close(); } finally { await rm(root, { recursive: true, force: true }); } });
	const session = main.openSession(handshake);
	const createStore = () => createSoundscaperProjectStore({ indexedDB: createInstrumentedIndexedDB(), preferOpfs: false,
		storageManager: { estimate: async () => ({ usage: 0, quota: 1024 ** 3 }), persisted: async () => true,
			persist: async () => true } as unknown as StorageManager,
	});
	const store = createStore();
	context.after(() => store.close());
	await store.ready();
	let remoteReads = 0;
	let beforeRemoteReturn: (() => void) | undefined;
	const bridgeProperty = Object.getOwnPropertyDescriptor(globalThis, 'soundscaperProjectLibraryDesktop');
	Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', { configurable: true, enumerable: true, value: Object.freeze({ v1: Object.freeze({
		...soundscaperBridge(main, session, handshake, {}),
		async readBodyChunk(request: unknown) {
			remoteReads += 1;
			const bytes = await session.readBodyChunk(request);
			beforeRemoteReturn?.();
			return bytes;
		},
	}) }) });
	context.after(() => {
		if (bridgeProperty) Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', bridgeProperty);
		else Reflect.deleteProperty(globalThis, 'soundscaperProjectLibraryDesktop');
	});
	const left = Float32Array.from({ length: CHUNK_FRAMES }, (_, index) => index === 0 ? -0 : (index % 101 - 50) / 128);
	const right = Float32Array.from({ length: CHUNK_FRAMES }, (_, index) => (index % 137 - 68) / 256);
	const packet = Buffer.alloc(4 + left.byteLength + right.byteLength);
	packet.writeUInt32LE(CHUNK_FRAMES);
	for (const [index, value] of left.entries()) packet.writeFloatLE(value, 4 + index * 4);
	for (const [index, value] of right.entries()) packet.writeFloatLE(value, 4 + left.byteLength + index * 4);
	const framed = Buffer.concat(Array.from({ length: CHUNK_COUNT }, () => packet));
	const digest = createHash('sha256').update(framed).digest('hex');
	const input = createAudioSource({ id: 'performance-original', frameCount: FRAMES, channelCount: 2, sampleRate: RATE, chunkFrames: CHUNK_FRAMES });
	const frozen = createAudioSource({ ...input, id: 'frozen-cue', storageKey: 'rendered:frozen-cue', contentSha256: digest });
	const guides = Array.from({ length: 128 }, (_, index) => createAudioSource({
		id: `unrelated-guide-${String(index)}`, frameCount: 96, channelCount: 1, sampleRate: RATE,
	}));
	const guideIds = new Set(guides.map(({ id }) => id));
	const clip = createAudioClip({ id: 'opening-clip', sourceId: input.id, durationFrames: FRAMES });
	const track = createAudioTrack({ id: 'opening-track', clipIds: [clip.id], audioFreeze: {
		schemaVersion: 1, capturePosition: 'post-insert-pre-strip', derivedSourceId: frozen.id, renderStartFrame: 0, renderFrameCount: FRAMES,
		inputDigestSha256: digest, rackDigestSha256: digest, automationDigestSha256: digest, freshnessDigestSha256: digest,
	} });
	const original = createSoundscaperProject({ id: 'freeze-open-proof', sources: [input, frozen, ...guides], clips: [clip], tracks: [track] });
	const alias = 'frozen-cue-in-snapshot';
	const savedTrack = original.tracks[0];
	assert.ok(savedTrack?.type === 'audio');
	const archivedTrack = { ...savedTrack, audioFreeze: { ...normalizeAudioTrackFreezeV1(savedTrack.audioFreeze), derivedSourceId: alias } };
	const saved = {
		...captureSessionSnapshot({ ...original, tracks: [archivedTrack] },
			{ id: 'saved-cue', name: 'Saved cue', createdAt: original.createdAt }, [input.id, frozen.id]),
		sourceBindings: { [frozen.id]: alias },
	};
	const project = { ...original, metadata: { ...original.metadata, sessionSnapshots: [saved] } };
	for (const source of [input, frozen]) {
		const writer = await store.beginSourceWrite(source.storageKey, source);
		for (let index = 0; index < CHUNK_COUNT; index++) await writer.write([left, right]);
		await writer.commit();
	}
	const renderer = await connectSoundscaperDesktopProjectLibraryRenderer(PROFILE,
		{ store: store as unknown as SoundscaperDesktopProjectLibraryShadowStore });
	assert.ok(renderer);
	const adapter = createSoundscaperDesktopProjectStoreAdapter(PROFILE, { localStore: store, desktopProjectLibrary: renderer });
	assert.deepEqual(await adapter.createScapeProjectIfAbsent(project), project);
	const bundle = await session.readProjectBundle(project.id);
	const binding = bundle?.bodies[0];
	assert.ok(bundle && binding);
	assert.deepEqual(bundle.bodies.map(({ sourceId, storageKey, sha256 }) => [sourceId, storageKey, sha256]),
		[[frozen.id, frozen.storageKey, digest], [alias, frozen.storageKey, digest]]);
	assert.equal(binding.byteLength, framed.length);
	const pcmBuffers = new WeakSet<ArrayBufferLike>();
	const sourceReader = store.readSourceChunks.bind(store);
	let verifiedBytes = 0;
	let copiedBytes = 0;
	let verify = true;
	let damage: 'short-plane' | 'signed-zero' | null = null;
	let stopAtRead: (() => void) | undefined;
	let cleanupError: Error | undefined;
	let closedCursors = 0;
	function observeCursorClose(): void {
		closedCursors += 1;
		if (cleanupError) throw cleanupError;
	}
	context.mock.method(store, 'readSourceChunks', async function* (...args: Parameters<typeof store.readSourceChunks>) {
		const observed = args[0] === frozen.storageKey;
		try {
			for await (const chunk of sourceReader(...args)) {
				if (observed) {
					if (verify) {
						for (const plane of chunk.channels) {
							pcmBuffers.add(plane.buffer);
							verifiedBytes += plane.byteLength;
						}
					}
					stopAtRead?.();
					if (damage === 'short-plane') { yield { ...chunk, channels: chunk.channels.map(plane => plane.subarray(0, -1)) }; return; }
					if (damage === 'signed-zero') {
						const [left, ...rest] = chunk.channels;
						assert.ok(left && Object.is(left[0], -0));
						const altered = left.slice();
						altered[0] = 0;
						yield { ...chunk, channels: [altered, ...rest] };
						continue;
					}
				}
				yield chunk;
			}
		} finally {
			if (observed) observeCursorClose();
		}
	});
	const slice = Uint8Array.prototype.slice;
	const copies = context.mock.method(Uint8Array.prototype, 'slice', function countPlaneCopies(this: Uint8Array, start?: number, end?: number) {
		const result = slice.call(this, start, end);
		if (verify && pcmBuffers.has(this.buffer)) copiedBytes += result.byteLength;
		return result;
	});
	let unrelatedIndexEntries = 0;
	const set = Map.prototype.set;
	const inserts = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
		if (typeof key === 'string' && guideIds.has(key) && new Error().stack?.includes('indexFreezeSources')) unrelatedIndexEntries += 1;
		return set.call(this, key, value);
	});
	try { assert.deepEqual(await renderer.readProject(project.id), project); }
	finally { verify = false; copies.mock.restore(); inserts.mock.restore(); }
	assert.equal(unrelatedIndexEntries, 0);
	context.diagnostic(`${String(verifiedBytes)} PCM plane bytes read across two bindings`);
	assert.equal(verifiedBytes, FRAMES * 2 * Float32Array.BYTES_PER_ELEMENT);
	assert.equal(closedCursors, 1);
	assert.equal(remoteReads, 0);
	if (new Uint8Array(Uint16Array.of(1).buffer)[0] === 1) assert.equal(copiedBytes, 0);

	damage = 'short-plane';
	await assert.rejects(renderer.readProject(project.id), /noncanonical PCM chunk geometry/u);
	assert.equal(closedCursors, 2);
	const refusedCleanup = new Error('Stored Freeze cursor failed to close.');
	cleanupError = refusedCleanup;
	await assert.rejects(renderer.readProject(project.id), (error: unknown) => error instanceof AggregateError
		&& error.errors[0] instanceof Error && /noncanonical PCM chunk geometry/u.test(error.errors[0].message)
		&& error.errors[1] === refusedCleanup);
	assert.equal(closedCursors, 3);
	cleanupError = undefined;
	damage = null;
	const cancellation = new AbortController();
	const reason = new DOMException('Cancel local Freeze verification.', 'AbortError');
	stopAtRead = () => cancellation.abort(reason);
	await assert.rejects(renderer.readProject(project.id, { signal: cancellation.signal }), (error: unknown) => error === reason);
	assert.equal(closedCursors, 4);
	stopAtRead = undefined;
	damage = 'signed-zero';
	await assert.rejects(renderer.readProject(project.id), /changed canonical PCM bytes/u);
	assert.equal(closedCursors, 5);
	assert.equal(remoteReads, 0);
	damage = null;

	const stale = new Error('Another project open replaced this one');
	let current = true;
	const assertCurrent = () => { if (!current) throw stale; };
	let localReads = 0;
	stopAtRead = () => { localReads += 1; current = false; };
	await assert.rejects(renderer.readProject(project.id, { assertCurrent }), (error: unknown) => error === stale);
	assert.equal(closedCursors, 6);
	stopAtRead = undefined;

	const freshStore = createStore();
	context.after(() => freshStore.close());
	await freshStore.ready();
	const freshRenderer = await connectSoundscaperDesktopProjectLibraryRenderer(PROFILE,
		{ store: freshStore as unknown as SoundscaperDesktopProjectLibraryShadowStore });
	assert.ok(freshRenderer);
	assert.ok(framed.byteLength > SOUNDSCAPER_DESKTOP_MAXIMUM_CHUNK_BYTES);
	current = true;
	beforeRemoteReturn = () => { current = false; };
	await assert.rejects(freshRenderer.readProject(project.id, { assertCurrent }), (error: unknown) => error === stale);
	assert.equal(remoteReads, 1);
	assert.equal(localReads, 1);
	assert.equal(await freshStore.getSourceMetadata(frozen.storageKey), null);
	assert.equal(await freshStore.loadProject(project.id), null);
	current = true;
	beforeRemoteReturn = undefined;
	assert.deepEqual(await freshRenderer.readProject(project.id, { assertCurrent }), project);
	assert.equal(remoteReads, 3);
	let recoveredChunks = 0;
	for await (const chunk of freshStore.readSourceChunks(frozen.storageKey)) {
		assert.deepEqual(chunk.channels, [left, right]);
		recoveredChunks += 1;
	}
	assert.equal(recoveredChunks, CHUNK_COUNT);
	for (let offset = 0; offset < framed.length; offset += SOUNDSCAPER_DESKTOP_MAXIMUM_CHUNK_BYTES) {
		const length = Math.min(SOUNDSCAPER_DESKTOP_MAXIMUM_CHUNK_BYTES, framed.length - offset);
		const actual = await session.readBodyChunk({ projectId: project.id, metadataRevision: bundle.metadataRevision,
			projectRevision: bundle.project.projectRevision, projectSha256: bundle.project.sha256, body: binding, offset, length,
		});
		assert.deepEqual(Buffer.from(actual), framed.subarray(offset, offset + length));
	}

	const beforeUnversioned = closedCursors;
	const readMetadata = store.getSourceMetadata.bind(store);
	const unversioned = context.mock.method(store, 'getSourceMetadata', async (key: string) => {
		const metadata = await readMetadata(key);
		return key === frozen.storageKey && metadata ? { ...metadata, sourceToken: null } : metadata;
	});
	try { assert.deepEqual(await renderer.readProject(project.id), project); }
	finally { unversioned.mock.restore(); }
	assert.equal(closedCursors - beforeUnversioned, 2);

	const replacingStore = createStore();
	context.after(() => replacingStore.close());
	await replacingStore.ready();
	const originalWriter = await replacingStore.beginSourceWrite(frozen.storageKey, frozen);
	for (let index = 0; index < CHUNK_COUNT; index++) await originalWriter.write([left, right]);
	const { sourceToken: expectedSourceToken } = await originalWriter.commit({}, { ifAbsent: true });
	assert.ok(typeof expectedSourceToken === 'string');
	const replacement = await replacingStore.beginSourceWrite(frozen.storageKey, frozen);
	const replacedLeft = left.slice();
	replacedLeft[0] = 0;
	await replacement.write([replacedLeft, right]);
	for (let index = 1; index < CHUNK_COUNT; index++) await replacement.write([left, right]);
	const replacingRenderer = await connectSoundscaperDesktopProjectLibraryRenderer(PROFILE,
		{ store: replacingStore as unknown as SoundscaperDesktopProjectLibraryShadowStore });
	assert.ok(replacingRenderer);
	const readReplacingMetadata = replacingStore.getSourceMetadata.bind(replacingStore);
	let metadataReads = 0;
	const change = context.mock.method(replacingStore, 'getSourceMetadata', async (key: string) => {
		// The first two reads bracket the original PCM verification. Change the
		// generation during the next logical binding's live metadata lookup.
		if (key === frozen.storageKey && ++metadataReads === 3) {
			const current = await replacement.commit({}, { ifAbsent: false, expectedSourceToken });
			assert.notEqual(current.sourceToken, expectedSourceToken);
		}
		return readReplacingMetadata(key);
	});
	try { await assert.rejects(replacingRenderer.readProject(project.id), /changed canonical PCM bytes/u); }
	finally { change.mock.restore(); await replacement.abort(); }
	assert.equal(await replacingStore.loadProject(project.id), null);
	assert.equal(remoteReads, 3);

	await context.test('a single warm Freeze body cannot attach a shadow to a generation replaced during verification', async child => {
		const single = createSoundscaperProject({ ...original, id: 'single-freeze-open-proof' });
		assert.deepEqual(await adapter.createScapeProjectIfAbsent(single), single);
		const published = await session.readProjectBundle(single.id);
		assert.equal(published?.bodies.length, 1);
		const local = createStore();
		child.after(() => local.close());
		await local.ready();
		const prior = await local.beginSourceWrite(frozen.storageKey, frozen);
		const successor = await local.beginSourceWrite(frozen.storageKey, frozen);
		for (let index = 0; index < CHUNK_COUNT; index++) {
			await prior.write([left, right]);
			await successor.write([index === 0 ? replacedLeft : left, right]);
		}
		const { sourceToken } = await prior.commit({}, { ifAbsent: true });
		assert.ok(typeof sourceToken === 'string');
		const localRenderer = await connectSoundscaperDesktopProjectLibraryRenderer(PROFILE,
			{ store: local as unknown as SoundscaperDesktopProjectLibraryShadowStore });
		assert.ok(localRenderer);
		const readChunks = local.readSourceChunks.bind(local);
		let replaced = false;
		const commitAtEnd = child.mock.method(local, 'readSourceChunks', async function* (...args: Parameters<typeof readChunks>) {
			yield* readChunks(...args);
			if (args[0] === frozen.storageKey) {
				const newer = await successor.commit({}, { ifAbsent: false, expectedSourceToken: sourceToken });
				assert.notEqual(newer.sourceToken, sourceToken);
				replaced = true;
			}
		});
		try { await assert.rejects(localRenderer.readProject(single.id), /changed generation during verification/u); }
		finally { commitAtEnd.mock.restore(); await successor.abort(); }
		assert.equal(replaced, true);
		assert.equal(await local.loadProject(single.id), null);
		await assert.rejects(localRenderer.readProject(single.id), /changed canonical PCM bytes/u);
		const replacementToken = (await local.getSourceMetadata(frozen.storageKey))?.sourceToken;
		assert.ok(typeof replacementToken === 'string');
		const restored = await local.beginSourceWrite(frozen.storageKey, frozen);
		for (let index = 0; index < CHUNK_COUNT; index++) await restored.write([left, right]);
		await restored.commit({}, { ifAbsent: false, expectedSourceToken: replacementToken });
		assert.deepEqual(await localRenderer.readProject(single.id), single);
		assert.deepEqual(await session.readProjectBundle(single.id), published);
		assert.equal(remoteReads, 3);
	});
});
