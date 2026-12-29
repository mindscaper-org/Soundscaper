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
import {
	connectSoundscaperDesktopProjectLibraryRenderer, type SoundscaperDesktopProjectLibraryShadowStore,
} from '../src/soundscaper/desktop-project-library-renderer.ts';
import { createSoundscaperDesktopProjectStoreAdapter } from '../src/soundscaper/desktop-project-library-store-adapter.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { SOUNDSCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/soundscaper/editor-project-runtime-profile.ts';
import { createSoundscaperProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
import { soundscaperBridge } from './helpers/soundscaper-desktop-library-bridge.ts';
import { captureTestProperty } from './helpers/test-property-override.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

test('native Save plans Freeze bodies without reconstructing the dry named snapshots', async context => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-snapshot-save-scope-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath: root, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'snapshot-save-scope' },
		onLeaseLost() {}, testControl: null,
	}).catch(async (error: unknown) => { await rm(root, { force: true, recursive: true }); throw error; });
	context.after(async () => { try { await main.close(); } finally { await rm(root, { force: true, recursive: true }); } });
	const session = main.openSession(handshake);
	const store = createSoundscaperProjectStore({ indexedDB: createInstrumentedIndexedDB(), preferOpfs: false });
	context.after(() => store.close());
	await store.ready();
	const restoreSoundscaperProjectLibraryDesktop = captureTestProperty(globalThis, 'soundscaperProjectLibraryDesktop');
	context.after(restoreSoundscaperProjectLibraryDesktop);
	Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', {
		configurable: true, enumerable: true, value: Object.freeze({ v1: soundscaperBridge(main, session, handshake, {}) }),
	});
	const pcm = Float32Array.of(-0, 0.125);
	const bytes = new Uint8Array(12);
	const packet = new DataView(bytes.buffer);
	packet.setUint32(0, pcm.length, true);
	packet.setFloat32(4, pcm[0]!, true);
	packet.setFloat32(8, pcm[1]!, true);
	const sha256 = createHash('sha256').update(bytes).digest('hex');
	const input = createAudioSource({ id: 'snapshot-input', frameCount: 2, sampleRate: 48_000, channelCount: 1, chunkFrames: 2 });
	const frozen = createAudioSource({ ...input, id: 'frozen-cue', storageKey: 'rendered:frozen-cue', contentSha256: sha256 });
	const clip = createAudioClip({ id: 'snapshot-clip', sourceId: input.id, durationFrames: 2 });
	const track = createAudioTrack({ id: 'snapshot-track', clipIds: [clip.id] });
	const dry = createSoundscaperProject({ id: 'snapshot-save-scope', sources: [input, frozen], clips: [clip], tracks: [track] });
	const captured = createSoundscaperProject({ ...dry, featureRequirements: undefined, tracks: [{ ...track, audioFreeze: {
		schemaVersion: 1, capturePosition: 'post-insert-pre-strip', derivedSourceId: frozen.id, renderStartFrame: 0,
		renderFrameCount: 2, inputDigestSha256: sha256, rackDigestSha256: sha256, automationDigestSha256: sha256, freshnessDigestSha256: sha256,
	} }] });
	const capturedTrack = captured.tracks[0];
	assert.ok(capturedTrack?.type === 'audio');
	const alias = 'frozen-cue-in-snapshot';
	const alternateTrack = { ...capturedTrack, audioFreeze: { ...normalizeAudioTrackFreezeV1(capturedTrack.audioFreeze), derivedSourceId: alias } };
	const sourceIds = captured.sources.map(({ id }) => id);
	const snapshot = (index: number) => ({ id: `saved-${String(index)}`, name: `Saved arrangement ${String(index)}`, createdAt: dry.createdAt });
	const alternatives = createFixtureArray(16, (index) => captureSessionSnapshot(dry, snapshot(index), sourceIds));
	alternatives.push({
		...captureSessionSnapshot({ ...captured, tracks: [alternateTrack] }, snapshot(alternatives.length), sourceIds),
		sourceBindings: { [frozen.id]: alias },
	});
	const project = { ...dry, metadata: { ...dry.metadata, sessionSnapshots: alternatives } };
	const writer = await store.beginSourceWrite(frozen.storageKey, frozen);
	await writer.write([pcm]);
	await writer.commit();
	const renderer = await connectSoundscaperDesktopProjectLibraryRenderer(PROFILE,
		{ store: store as unknown as SoundscaperDesktopProjectLibraryShadowStore });
	assert.ok(renderer);
	const adapter = createSoundscaperDesktopProjectStoreAdapter(PROFILE, { localStore: store, desktopProjectLibrary: renderer });

	const fromEntries = Object.fromEntries;
	let projections = 0;
	const observed = context.mock.method(Object, 'fromEntries', (...args: Parameters<typeof fromEntries>) => {
		const items = args[0];
		const pair: unknown = Array.isArray(items) ? items[0] : undefined;
		if (Array.isArray(pair)) {
			const [key, id]: readonly unknown[] = pair;
			if (key === 'id' && id === project.id && new Error().stack?.includes('at soundscaperDesktopFreezeBodiesFromSnapshot')) projections += 1;
		}
		return fromEntries(...args);
	});
	try { assert.deepEqual(await adapter.createScapeProjectIfAbsent(project), project); }
	finally { observed.mock.restore(); }
	const bundle = await session.readProjectBundle(project.id);
	const body = bundle?.bodies[0];
	assert.ok(bundle && body);
	assert.equal(bundle.document, JSON.stringify(project));
	assert.deepEqual(bundle.bodies.map(({ sourceId, storageKey, sha256 }) => [sourceId, storageKey, sha256]), [[alias, frozen.storageKey, sha256]]);
	assert.deepEqual(await session.readBodyChunk({
		projectId: project.id, metadataRevision: bundle.metadataRevision, projectRevision: bundle.project.projectRevision,
		projectSha256: bundle.project.sha256, body, offset: 0, length: bytes.byteLength,
	}), bytes);
	context.diagnostic(`${String(projections)} named snapshot projections during renderer Freeze planning and admission`);
	assert.equal(projections, 2);

	const damaged = { ...project, metadata: { ...project.metadata, sessionSnapshots: [
		{ ...alternatives[0]!, sourceIds: ['missing-source'] }, ...alternatives.slice(1),
	] } };
	await assert.rejects(adapter.createScapeProjectIfAbsent(damaged), /snapshot references missing/u);
});
