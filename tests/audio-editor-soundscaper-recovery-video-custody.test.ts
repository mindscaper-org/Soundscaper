/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createVideoSource } from '../src/common/editor/project-media-factory.ts';
import { createVideoTimingAssetPublication } from '../src/common/editor/video-timing-asset.ts';
import { digestMediaContent } from '../src/common/media/content-digest.ts';
import { readSoundscaperRecoveryAvailableMediaSources } from '../src/soundscaper/editor-project-recovery-media.ts';
import { inspectSoundscaperProjectRecovery } from '../src/soundscaper/editor-project-recovery-service.ts';
import { createSoundscaperEphemeralProjectStore, createSoundscaperProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

const CAMERA_RATE = { num: 30, den: 1 };

void test('retained reviews see a managed video body appear, change and disappear', async context => {
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await store.close(); });
	const { body, source } = await camera();
	const missingMemo = new Map<string, boolean>();
	const verifiedMemo = new Map<string, boolean>();
	const read = (revision: number, memo: Map<string, boolean>) => readSoundscaperRecoveryAvailableMediaSources(store,
		{ id: 'camera-review', revision, sources: [source] }, memo);
	const absent = await read(0, missingMemo);
	await store.writeMediaAsset(source.storageKey, body);
	const appeared = await read(1, missingMemo);
	const verified = await read(1, verifiedMemo);
	await store.deleteMediaAsset(source.storageKey);
	await store.writeMediaAsset(source.storageKey, new Blob(['altered! video body'], { type: body.type }));
	const replaced = await read(2, verifiedMemo);
	await store.deleteMediaAsset(source.storageKey);
	const deleted = await read(3, verifiedMemo);
	await store.writeMediaAsset(source.storageKey, body);
	const restored = await read(4, verifiedMemo);

	const available = new Set([source.id]);
	assert.deepEqual({ absent, appeared, verified, replaced, deleted, restored }, {
		absent: new Set(), appeared: available, verified: available,
		replaced: new Set(), deleted: new Set(), restored: available,
	});
});

void test('retained reviews recheck the timing body when the original video is still present', async context => {
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await store.close(); });
	const { body, source: original } = await camera();
	const timing = createVideoTimingAssetPublication(original.contentSha256, {
		timescale: 48_000, presentationTicks: [0n], finalFrameDurationTicks: 1_600n,
	});
	const source = { ...original, timingAsset: timing.reference };
	const timingKey = timing.reference.storageKey;
	const timingBody = new Blob([Uint8Array.from(timing.bytes)]);
	const memo = new Map<string, boolean>();
	const read = (revision: number) => readSoundscaperRecoveryAvailableMediaSources(store,
		{ id: 'timed-camera-review', revision, sources: [source] }, memo);
	await store.writeMediaAsset(source.storageKey, body);
	await store.writeMediaAsset(timingKey, timingBody);
	const verified = await read(0);
	await store.deleteMediaAsset(timingKey);
	const deleted = await read(1);
	await store.writeMediaAsset(timingKey, new Blob([new Uint8Array(timingBody.size)]));
	const corrupt = await read(2);
	await store.deleteMediaAsset(timingKey);
	await store.writeMediaAsset(timingKey, timingBody);
	const restored = await read(3);
	const available = new Set([source.id]);
	assert.deepEqual({ verified, deleted, corrupt, restored }, {
		verified: available, deleted: new Set(), corrupt: new Set(), restored: available,
	});
});

void test('retained reviews revalidate the linked original behind an unchanged binding', async context => {
	const { body, source } = await camera();
	const original = { blob: body, locatorRevision: 'recovery_camera_version_01' };
	let current: typeof original | null = original;
	const store = createSoundscaperProjectStore({ indexedDB: null, preferOpfs: false,
		linkedVideoOriginalPort: { load: () => current } });
	context.after(async () => { await store.close(); });
	const projectId = 'linked-camera-review';
	await store.bindLinkedVideoOriginal(projectId, source, 'recovery_camera_locator_01', { expectedSnapshot: body });
	const memo = new Map<string, boolean>();
	const read = (revision: number) => readSoundscaperRecoveryAvailableMediaSources(store,
		{ id: projectId, revision, sources: [source] }, memo);
	const verified = await read(0);
	current = null;
	const missing = await read(1);
	current = original;
	const restored = await read(2);
	const available = new Set([source.id]);
	assert.deepEqual({ verified, missing, restored }, { verified: available, missing: new Set(), restored: available });
});

void test('identical saved camera replicas recheck custody before reusing a repair', async context => {
	const { body, source } = await camera();
	const original = { blob: body, locatorRevision: 'recovery_replica_version_01' };
	let current: typeof original | null = original;
	const store = createSoundscaperProjectStore({ indexedDB: null, preferOpfs: false,
		linkedVideoOriginalPort: { load: () => current } });
	context.after(async () => { await store.close(); });
	const project = createSoundscaperProject({ id: 'recovery-camera-replica', sources: [source], revision: 1 });
	await store.bindLinkedVideoOriginal(project.id, source, 'recovery_replica_locator_01', { expectedSnapshot: body });
	const read = store.resolveLinkedVideoOriginal.bind(store);
	store.resolveLinkedVideoOriginal = async (...args) => {
		const result = await read(...args);
		current = null;
		return result;
	};
	store.readProjectRecoveryCandidates = async () => [
		{ key: 'current', kind: 'current', revision: 1, project },
		{ key: 'identical', kind: 'revision', revision: 1, project: structuredClone(project) },
	];
	const inspection = await inspectSoundscaperProjectRecovery(store, project.id);
	assert.deepEqual(inspection.candidates.map(candidate => candidate.status), ['usable', 'repairable']);
	assert.ok(inspection.candidates[1]?.changes.some(change => change.path === 'sources[0]' && change.reasonCode === 'media-unavailable'));
});

void test('unchanged immutable video bodies reuse their digest after each fresh store lookup', async context => {
	const { body, source } = await camera();
	const project = createSoundscaperProject({ id: 'recovery-immutable-camera', sources: [source], revision: 1 });
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await store.close(); });
	let lookups = 0;
	store.loadMediaAsset = async (key: string) => {
		assert.equal(key, source.storageKey);
		lookups += 1;
		return await Promise.resolve(body);
	};
	store.readProjectRecoveryCandidates = async () => [
		{ key: 'current', kind: 'current', revision: 1, project },
		{ key: 'identical', kind: 'revision', revision: 1, project: structuredClone(project) },
		{ key: 'older', kind: 'revision', revision: 0, project: { ...project, revision: 0 } },
	];
	const readBytes = Blob.prototype.arrayBuffer;
	let hashes = 0;
	const mock = context.mock.method(Blob.prototype, 'arrayBuffer', function (this: Blob) {
		hashes += 1;
		return readBytes.call(this);
	});
	try {
		const inspection = await inspectSoundscaperProjectRecovery(store, project.id);
		assert.deepEqual(inspection.candidates.map(candidate => candidate.status), ['usable', 'usable', 'usable']);
		assert.deepEqual({ lookups, hashes }, { lookups: 3, hashes: 1 });
	} finally { mock.mock.restore(); }
});

async function camera() {
	const body = new Blob(['original video body'], { type: 'video/mp4' });
	const source = createVideoSource({ id: 'retained-camera', mimeType: 'video/mp4', width: 16, height: 16,
		sampleFrameCount: 1_600, sourceFrameCount: 1, frameRate: CAMERA_RATE, contentSha256: await digestMediaContent(body) });
	return { body, source };
}
