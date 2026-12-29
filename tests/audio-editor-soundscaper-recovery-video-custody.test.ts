/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { openAsBlob } from 'node:fs';
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ALL_FORMATS, BlobSource, BufferTarget, EncodedPacket, EncodedPacketSink, EncodedVideoPacketSource, Input, Mp4OutputFormat, Output } from 'mediabunny';
import { createVideoClip, createVideoSource, createVideoTrack } from '../src/common/editor/project-media-factory.ts';
import { createVideoTimingAssetPublication } from '../src/common/editor/video-timing-asset.ts';
import { canonicalMediaContentBlob, digestMediaContent, MEDIA_CONTENT_DIGEST_CHUNK_BYTES } from '../src/common/media/content-digest.ts';
import { readSoundscaperRecoveryAvailableMediaSources } from '../src/soundscaper/editor-project-recovery-media.ts';
import { createSoundscaperProjectRecoveryCopy, inspectSoundscaperProjectRecovery } from '../src/soundscaper/editor-project-recovery-service.ts';
import { soundscaperRecoveryVideoAvailable, type SoundscaperRecoveryVideoEvidence } from '../src/soundscaper/editor-project-recovery-video.ts';
import { createSoundscaperEphemeralProjectStore, createSoundscaperProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { videoTimingProbeMedia } from './browser/fixtures/video-timing-probe-media.js';
import { unequalAvPreviewFixture } from './helpers/unequal-av-preview-fixture.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

const CAMERA_RATE = { num: 30, den: 1 };

for (const damage of ['clip kind', 'clip sequence', 'track and clip kinds', 'clip kind with changed timing bytes',
	'original digest', 'original digest with damaged metadata', 'original digest with changed picture bytes',
	'original digest with changed timing bytes', 'source frame count', 'source frame count with damaged metadata',
	'source frame count with changed timing bytes', 'source frame count with an explicit conflicting value',
	'timing byteLength', 'timing frameCount', 'timing timescale with damaged metadata', 'timing finalFrameDurationTicks',
	'timing finalFrameDurationTicks with a conflicting timescale', 'timing byteLength with changed timing bytes',
	'picture source kind', 'picture source kind and count with damaged metadata', 'picture source kind with changed timing bytes',
	'picture source kind with changed picture bytes', 'picture source kind with an explicit conflicting kind',
	'picture codec', 'picture codec with damaged metadata', 'picture codec on an untimed source', 'picture codec with changed timing bytes',
	'picture codec with an explicit conflicting value'] as const) {
	void test(`File Recover Project checks verified local picture ownership after missing ${damage}`, async context => {
		const store = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await store.close(); });
		const body = await cameraWithFrames(3);
		const digest = await digestMediaContent(body);
		const timing = createVideoTimingAssetPublication(digest, {
			timescale: 30_000, presentationTicks: [0n, 1_000n, 2_000n], finalFrameDurationTicks: 1_000n,
		});
		const timed = damage !== 'picture codec on an untimed source';
		const source = createVideoSource({ id: 'local-camera', mimeType: 'video/mp4', videoCodec: 'avc', width: 64, height: 32,
			sampleFrameCount: 4_800, sourceFrameCount: 3, frameRate: CAMERA_RATE, contentSha256: digest,
			...(timed ? { timingAsset: timing.reference, timingDecision: { mode: 'exact', rate: CAMERA_RATE } } : {}),
			characteristics: { videoCodec: 'avc' } });
		const sequence = { id: 'programme', rate: CAMERA_RATE, trackIds: ['picture-track'] };
		const clip = createVideoClip({ id: 'local-clip', sourceId: source.id, sequenceId: sequence.id, sequenceStartFrame: 3,
			sequenceFrameCount: 2, sourceInFrame: 1, sourceFrameCount: 2,
		}, { source, sequence, projectSampleRate: 48_000 });
		const track = createVideoTrack({ id: 'picture-track', clipIds: [clip.id], locked: true });
		const project = createSoundscaperProject({ id: 'local-picture-recovery', sources: [source], clips: [clip],
			tracks: [track], primarySequenceId: sequence.id, sequences: [sequence] });
		await store.writeMediaAsset(source.storageKey, body);
		await store.writeMediaAsset(timing.reference.storageKey, new Blob([Uint8Array.from(timing.bytes)]));
		await store.saveProject(project);
		const rawClip = { ...clip };
		const rawTrack = { ...track };
		const rawSource = { ...project.sources[0] };
		const timingField = (['byteLength', 'frameCount', 'timescale', 'finalFrameDurationTicks'] as const)
			.find(key => damage.startsWith(`timing ${key}`));
		const pictureKind = damage.startsWith('picture source kind');
		const pictureKindAndCount = damage === 'picture source kind and count with damaged metadata';
		const conflictingKind = damage === 'picture source kind with an explicit conflicting kind';
		const conflictingCodec = damage === 'picture codec with an explicit conflicting value';
		const sourceField = timingField ? `timingAsset.${timingField}` : pictureKind ? 'kind' : damage.startsWith('original digest') ? 'contentSha256'
			: damage.startsWith('source frame count') ? 'sourceFrameCount' : damage.startsWith('picture codec') ? 'videoCodec' : null;
		const conflictingCount = damage === 'source frame count with an explicit conflicting value';
		const conflictingSummary = damage === 'timing finalFrameDurationTicks with a conflicting timescale';
		const field = sourceField ?? (damage === 'clip sequence' ? 'sequenceId' : 'kind');
		if (timingField) {
			const rawTiming = { ...timing.reference };
			Reflect.deleteProperty(rawTiming, timingField);
			if (conflictingSummary) rawTiming.timescale = 29_970;
			Object.assign(rawSource, { timingAsset: rawTiming });
		} else if (conflictingCount) Object.assign(rawSource, { sourceFrameCount: 2 });
		else if (conflictingKind) Object.assign(rawSource, { kind: 'audio' });
		else if (conflictingCodec) Object.assign(rawSource, { videoCodec: 'vp9' });
		else Reflect.deleteProperty(sourceField ? rawSource : rawClip, field);
		if (pictureKindAndCount) Reflect.deleteProperty(rawSource, 'sourceFrameCount');
		if (damage === 'track and clip kinds') Reflect.deleteProperty(rawTrack, 'type');
		const metadata = damage.endsWith('damaged metadata') ? { ...project.metadata, year: 2026 } : project.metadata;
		const damaged = { ...project, metadata, sources: [rawSource], clips: [rawClip], tracks: [rawTrack] };
		store.memory.projects.set(project.id, damaged);
		const badOriginal = damage.endsWith('changed picture bytes');
		const badTiming = sourceField !== null && damage.endsWith('changed timing bytes');
		if (badOriginal || badTiming) {
			const key = badOriginal ? source.storageKey : timing.reference.storageKey;
			const changed = new Blob([new Uint8Array(badOriginal ? body.size : timing.reference.byteLength)]);
			const read = store.loadMediaAsset.bind(store);
			context.mock.method(store, 'loadMediaAsset', async (...args: Parameters<typeof read>) =>
				args[0] === key ? changed : await read(...args));
		}
		const inspection = await inspectSoundscaperProjectRecovery(store, project.id);
		assert.equal(inspection.candidates[0]?.status, 'repairable');
		const changes = inspection.candidates[0]?.changes ?? [];
		if (badOriginal || badTiming || conflictingCount || conflictingSummary || conflictingKind || conflictingCodec) {
			assert.ok(changes.some(({ path, reasonCode }) => path === 'sources[0]' && (conflictingCodec || reasonCode === 'media-unavailable')));
			assert.ok(changes.every(({ path }) => path !== `sources[0].${field}`));
			const recovered = await createSoundscaperProjectRecoveryCopy(store, inspection, 0);
			assert.deepEqual(recovered.project.sources, []);
			assert.deepEqual(recovered.project.clips, []);
			assert.deepEqual(store.memory.projects.get(project.id), damaged);
			return;
		}
		assert.deepEqual(changes.map(({ path }) => path).filter(path => /clips\[0\]\.|tracks\[0\]\.type|sources\[0\]\./u.test(path)),
			[`${sourceField ? 'sources' : 'clips'}[0].${field}`, ...(pictureKindAndCount ? ['sources[0].sourceFrameCount'] : []),
				...(damage === 'track and clip kinds' ? ['tracks[0].type'] : [])]);
		if (damage === 'clip kind with changed timing bytes') {
			const read = store.loadMediaAsset.bind(store);
			const changed = new Blob([new Uint8Array(timing.reference.byteLength)]);
			context.mock.method(store, 'loadMediaAsset', async (...args: Parameters<typeof read>) =>
				args[0] === timing.reference.storageKey ? changed : await read(...args));
			await assert.rejects(createSoundscaperProjectRecoveryCopy(store, inspection, 0), /candidate changed/u);
			assert.deepEqual((await store.listProjectRecoverySummaries()).map(({ id }) => id), [project.id]);
			return;
		}
		const recovered = await createSoundscaperProjectRecoveryCopy(store, inspection, 0);
		const reopened = await store.loadProject(recovered.project.id);
		assert.ok(reopened);
		assert.deepEqual(reopened.clips, project.clips);
		assert.deepEqual(reopened.tracks, project.tracks);
		assert.deepEqual(reopened.sequences, project.sequences);
		assert.deepEqual(reopened.sources, project.sources);
		assert.equal(await digestMediaContent(canonicalMediaContentBlob(await store.loadMediaAsset(source.storageKey))), digest);
		if (timed) assert.deepEqual(new Uint8Array(await canonicalMediaContentBlob(await store.loadMediaAsset(timing.reference.storageKey)).arrayBuffer()), timing.bytes);
		assert.deepEqual(store.memory.projects.get(project.id), damaged);
	});
}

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

void test('a temporarily unreadable timing snapshot cannot authorize a pictureless Recover Copy', async context => {
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await store.close(); });
	const directory = await mkdtemp(join(tmpdir(), 'soundscaper-recovery-timing-'));
	context.after(async () => { await rm(directory, { recursive: true }); });
	const fixture = videoTimingProbeMedia[0]!;
	const { nominalRate, timescale, presentationTicks, finalFrameDurationTicks, sourceSha256 } = fixture;
	const timing = createVideoTimingAssetPublication(sourceSha256, { timescale, presentationTicks, finalFrameDurationTicks });
	const path = join(directory, 'camera-timing');
	await writeFile(path, timing.bytes);
	let timingSnapshot = await openAsBlob(path);
	const read = store.loadMediaAsset.bind(store);
	store.loadMediaAsset = async (storageKey, options) => storageKey === timing.reference.storageKey
		? timingSnapshot : await read(storageKey, options);

	const source = createVideoSource({ id: fixture.id, name: fixture.file.name, mimeType: fixture.file.mimeType,
		width: fixture.coded.width, height: fixture.coded.height, sampleRate: 48_000,
		sampleFrameCount: Number(presentationTicks.at(-1)! + finalFrameDurationTicks) * 48_000 / timescale,
		sourceFrameCount: presentationTicks.length, frameRate: nominalRate, contentSha256: sourceSha256,
		timingAsset: timing.reference, timingDecision: { mode: 'exact', rate: nominalRate },
	});
	const sequence = { id: 'camera-sequence', rate: nominalRate };
	const clip = createVideoClip({ id: 'camera-clip', sourceId: source.id, sequenceId: sequence.id,
		sequenceStartFrame: 0, sequenceFrameCount: 1, sourceInFrame: 0, sourceFrameCount: 1,
	}, { source, sequence, projectSampleRate: 48_000 });
	const track = createVideoTrack({ id: 'camera-track', clipIds: [clip.id] });
	const project = createSoundscaperProject({ id: 'timing-read-custody', primarySequenceId: sequence.id, sources: [source],
		clips: [clip], tracks: [track], sequences: [{ ...sequence, trackIds: [track.id] }] });
	const original = Uint8Array.from(fixture.file.buffer);
	await store.writeMediaAsset(source.storageKey, new Blob([original], { type: source.mimeType }));
	await store.saveProject(project);
	const healthy = await inspectSoundscaperProjectRecovery(store, project.id);
	assert.deepEqual(healthy.candidates.map(({ status }) => status), ['usable', 'usable']);

	// Lose the existing filesystem snapshot without changing the saved bytes or timing descriptor.
	await utimes(path, new Date(1_000), new Date(1_000));
	assert.equal(timingSnapshot.size, timing.reference.byteLength);
	await assert.rejects(timingSnapshot.arrayBuffer(), { name: 'NotReadableError' });
	const unreadable = await inspectSoundscaperProjectRecovery(store, project.id);
	assert.deepEqual(unreadable.candidates.map(({ status, changes }) => [status, changes]),
		[['unrecoverable', []], ['unrecoverable', []]]);
	await assert.rejects(createSoundscaperProjectRecoveryCopy(store, unreadable, 0), /cannot be restored/u);
	await assert.rejects(createSoundscaperProjectRecoveryCopy(store, healthy, 0), { name: 'NotReadableError' });
	assert.deepEqual((await store.listProjectRecoverySummaries()).map(({ id }) => id), [project.id]);

	timingSnapshot = await openAsBlob(path);
	const refreshed = await inspectSoundscaperProjectRecovery(store, project.id);
	assert.deepEqual(refreshed.candidates.map(({ status }) => status), ['usable', 'usable']);
	const copy = await createSoundscaperProjectRecoveryCopy(store, refreshed, 0);
	const reopened = await store.loadProject(copy.project.id);
	assert.ok(reopened);
	assert.deepEqual(reopened.sources, project.sources);
	assert.deepEqual(reopened.clips, project.clips);
	assert.deepEqual(reopened.tracks, project.tracks);
	assert.deepEqual(new Uint8Array(await canonicalMediaContentBlob(await store.loadMediaAsset(source.storageKey)).arrayBuffer()), original);
	assert.deepEqual(new Uint8Array(await timingSnapshot.arrayBuffer()), timing.bytes);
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

void test('retained reviews verify the original video body for each candidate', async context => {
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
		assert.deepEqual({ lookups, hashes }, { lookups: 3, hashes: 3 });
	} finally { mock.mock.restore(); }
});

for (const authority of ['digest-bound', 'legacy untimed'] as const) {
	void test(`a native Blob cannot hide an unreadable ${authority} original in a later recovery candidate`, async context => {
		const directory = await mkdtemp(join(tmpdir(), 'soundscaper-recovery-file-backed-picture-'));
		context.after(async () => { await rm(directory, { recursive: true, force: true }); });
		const { body, source } = await camera();
		const path = join(directory, 'camera.mp4');
		await writeFile(path, new Uint8Array(await body.arrayBuffer()));
		const snapshot = await openAsBlob(path);
		assert.equal(Object.getPrototypeOf(snapshot), Blob.prototype);
		const store = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await store.close(); });
		const savedSource = { ...source };
		if (authority === 'legacy untimed') Reflect.deleteProperty(savedSource, 'contentSha256');
		const project = createSoundscaperProject({ id: 'recovery-file-backed-camera', sources: [savedSource], revision: 1 });
		assert.equal(typeof project.sources[0]?.contentSha256 === 'string', authority === 'digest-bound');
		let lookups = 0;
		store.loadMediaAsset = async (key: string) => {
			assert.equal(key, source.storageKey);
			if (++lookups === 2) await utimes(path, new Date(1_000), new Date(1_000));
			return snapshot;
		};
		store.readProjectRecoveryCandidates = async () => [
			{ key: 'current', kind: 'current', revision: 1, project },
			{ key: 'identical', kind: 'revision', revision: 1, project: structuredClone(project) },
		];
		const inspection = await inspectSoundscaperProjectRecovery(store, project.id);
		assert.equal(lookups, 2);
		await assert.rejects(snapshot.arrayBuffer(), { name: 'NotReadableError' });
		assert.deepEqual(inspection.candidates.map(({ status, changes }) => [status, changes]),
			[['usable', []], ['unrecoverable', []]]);
	});
}

void test('File Recover Project rechecks each viable timing body and skips a disproven summary', async context => {
	const frames = 512;
	const body = await cameraWithFrames(frames);
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await store.close(); });
	const contentSha256 = await digestMediaContent(body);
	const timing = createVideoTimingAssetPublication(contentSha256, { timescale: 30_000,
		presentationTicks: createFixtureArray(frames, (index) => BigInt(index) * 1_000n), finalFrameDurationTicks: 1_000n });
	const source = createVideoSource({ id: 'camera', mimeType: 'video/mp4', videoCodec: 'avc', width: 64, height: 32,
		sampleFrameCount: frames * 1_600, sourceFrameCount: frames, frameRate: CAMERA_RATE, contentSha256,
		timingAsset: timing.reference, timingDecision: { mode: 'exact', rate: CAMERA_RATE } });
	const sequence = { id: 'programme', rate: CAMERA_RATE, trackIds: ['picture-track'] };
	const clip = createVideoClip({ id: 'picture', sourceId: source.id, sequenceId: sequence.id, sequenceStartFrame: 0,
		sequenceFrameCount: frames, sourceInFrame: 0, sourceFrameCount: frames,
	}, { source, sequence, projectSampleRate: 48_000 });
	const project = createSoundscaperProject({ id: 'retained-timing-revisions', sources: [source], clips: [clip],
		tracks: [createVideoTrack({ id: 'picture-track', clipIds: [clip.id] })], primarySequenceId: sequence.id, sequences: [sequence] });
	const timingBytes = Uint8Array.from(timing.bytes);
	await store.writeMediaAsset(source.storageKey, body);
	await store.writeMediaAsset(timing.reference.storageKey, new Blob([timingBytes]));
	const canonicalSource = project.sources[0];
	assert.ok(canonicalSource?.kind === 'video');
	for (let revision = 0; revision < 8; revision++) {
		const sources = revision === 3 ? [{ ...canonicalSource, timingAsset: { ...timing.reference, finalFrameDurationTicks: '1001' } }] : project.sources;
		await store.saveProject({ ...project, revision, title: `Cut ${revision}`, sources });
	}
	let reads = 0;
	let decodedClocks = 0;
	const arrayBuffer = Blob.prototype.arrayBuffer;
	const read = context.mock.method(Blob.prototype, 'arrayBuffer', function (this: Blob) {
		if (this.size === timingBytes.byteLength) reads++;
		return arrayBuffer.call(this);
	});
	const uint = DataView.prototype.getBigUint64;
	const decode = context.mock.method(DataView.prototype, 'getBigUint64', function (this: DataView, offset: number, littleEndian?: boolean) {
		if (this.byteLength === timingBytes.byteLength && offset === 24 && new Error().stack?.includes('at decodeVideoTimingAsset')) decodedClocks++;
		return uint.call(this, offset, littleEndian);
	});
	const inspection = await inspectSoundscaperProjectRecovery(store, project.id).finally(() => { decode.mock.restore(); read.mock.restore(); });
	assert.ok(inspection.candidates.length >= 8);
	for (const candidate of inspection.candidates) assert.equal(candidate.status, candidate.revision === 3 ? 'repairable' : 'usable');
	assert.equal(reads, inspection.candidates.length - 1);
	const copy = await createSoundscaperProjectRecoveryCopy(store, inspection, 0);
	const reopened = await store.loadProject(copy.project.id);
	assert.ok(reopened);
	assert.deepEqual(reopened.sources, project.sources);
	assert.deepEqual(reopened.clips, project.clips);
	assert.deepEqual(new Uint8Array(await canonicalMediaContentBlob(await store.loadMediaAsset(source.storageKey)).arrayBuffer()),
		new Uint8Array(await body.arrayBuffer()));
	assert.deepEqual(new Uint8Array(await canonicalMediaContentBlob(await store.loadMediaAsset(timing.reference.storageKey)).arrayBuffer()), timingBytes);
	const load = store.loadMediaAsset.bind(store);
	let timingLookups = 0;
	const replace = context.mock.method(store, 'loadMediaAsset', async (...args: Parameters<typeof load>) => (
		args[0] === timing.reference.storageKey && ++timingLookups === 2
			? new Blob([new Uint8Array(timingBytes.byteLength)]) : await load(...args)
	));
	const withReplacement = await inspectSoundscaperProjectRecovery(store, project.id).finally(() => { replace.mock.restore(); });
	assert.deepEqual(withReplacement.candidates.slice(0, 3).map(({ status }) => status), ['usable', 'repairable', 'usable']);
	assert.ok(withReplacement.candidates[1]?.changes.some(({ path, reasonCode }) => path === 'sources[0]' && reasonCode === 'media-unavailable'));
	context.diagnostic(`${String(decodedClocks)} timing indices decoded from ${String(reads)} fresh historical body reads`);
	assert.equal(decodedClocks, 1);
});

void test('recovery checks a previously decoded timing asset in bounded reads', async context => {
	const { body, source } = await camera();
	const chunkBytes = MEDIA_CONTENT_DIGEST_CHUNK_BYTES;
	const frames = chunkBytes / 4;
	assert.ok(source.contentSha256);
	const timing = createVideoTimingAssetPublication(source.contentSha256, {
		timescale: 30_000, presentationTicks: createFixtureArray(frames, (index) => BigInt(index) * 1_000n),
		finalFrameDurationTicks: 1_000n,
	});
	const timed = { ...source, sourceFrameCount: frames, sampleFrameCount: frames * 1_600, timingAsset: timing.reference };
	const evidence: SoundscaperRecoveryVideoEvidence = { timingReferences: new Map() };
	let timingBody = new Blob([Uint8Array.from(timing.bytes)]);
	let lookups = 0;
	const store = { loadMediaAsset(key: string) {
		if (key === source.storageKey) return Promise.resolve(body);
		assert.equal(key, timing.reference.storageKey);
		lookups++;
		return Promise.resolve(timingBody);
	} };
	const available = () => soundscaperRecoveryVideoAvailable(store, { id: 'large-timing-recovery' }, timed, evidence);
	assert.equal(await available(), true);
	const lengths: number[] = [];
	const arrayBuffer = Blob.prototype.arrayBuffer;
	const reads = context.mock.method(Blob.prototype, 'arrayBuffer', function (this: Blob) {
		if (this.size > body.size) lengths.push(this.size);
		return arrayBuffer.call(this);
	});
	try { assert.equal(await available(), true); }
	finally { reads.mock.restore(); }
	context.diagnostic(`Largest repeat read: ${String(Math.max(...lengths))} of ${String(timing.reference.byteLength)} timing bytes`);
	assert.deepEqual(lengths, [chunkBytes, chunkBytes, timing.reference.byteLength - 2 * chunkBytes]);
	const changed = Uint8Array.from(timing.bytes);
	changed[changed.length - 1] = changed[changed.length - 1]! ^ 1;
	timingBody = new Blob([changed]);
	assert.equal(await available(), false);
	assert.equal(lookups, 3);
});

void test('retained revisions reuse a verified clock shared by distinct managed pictures', async context => {
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await store.close(); });
	const first = await cameraWithFrames(3);
	const freeBox = Uint8Array.of(0, 0, 0, 8, 102, 114, 101, 101);
	const bodies = [first, new Blob([first, freeBox], { type: 'video/mp4' })];
	const projects = [];
	for (const [revision, body] of bodies.entries()) {
		const contentSha256 = await digestMediaContent(body);
		const timing = createVideoTimingAssetPublication(contentSha256, {
			timescale: 30_000, presentationTicks: [0n, 1_000n, 2_000n], finalFrameDurationTicks: 1_000n,
		});
		const source = createVideoSource({ id: `camera-${String(revision)}`, mimeType: 'video/mp4', videoCodec: 'avc', width: 64, height: 32,
			sampleFrameCount: 4_800, sourceFrameCount: 3, frameRate: CAMERA_RATE, contentSha256,
			timingAsset: timing.reference, timingDecision: { mode: 'exact', rate: CAMERA_RATE } });
		const sequence = { id: 'programme', rate: CAMERA_RATE, trackIds: ['picture-track'] };
		const clip = createVideoClip({ id: 'picture', sourceId: source.id, sequenceId: sequence.id, sequenceStartFrame: 0,
			sequenceFrameCount: 3, sourceInFrame: 0, sourceFrameCount: 3,
		}, { source, sequence, projectSampleRate: 48_000 });
		const project = createSoundscaperProject({ id: 'shared-local-timing-clock', revision, sources: [source], clips: [clip],
			tracks: [createVideoTrack({ id: 'picture-track', clipIds: [clip.id] })], primarySequenceId: sequence.id, sequences: [sequence] });
		await store.writeMediaAsset(source.storageKey, body);
		if (revision === 0) await store.writeMediaAsset(timing.reference.storageKey, new Blob([Uint8Array.from(timing.bytes)]));
		await store.saveProject(project);
		projects.push({ project, source, timing });
	}
	const [earlier, later] = projects;
	assert.ok(earlier && later);
	assert.equal(earlier.timing.reference.storageKey, later.timing.reference.storageKey);
	assert.notEqual(earlier.source.contentSha256, later.source.contentSha256);
	let decoded = 0;
	const readHeader = DataView.prototype.getBigUint64;
	const decode = context.mock.method(DataView.prototype, 'getBigUint64', function (this: DataView, offset: number, littleEndian?: boolean) {
		if (this.byteLength === earlier.timing.bytes.byteLength && offset === 24 && new Error().stack?.includes('at decodeVideoTimingAsset')) decoded++;
		return readHeader.call(this, offset, littleEndian);
	});
	const inspection = await inspectSoundscaperProjectRecovery(store, earlier.project.id).finally(() => { decode.mock.restore(); });
	assert.deepEqual(inspection.candidates.map(({ status }) => status), ['usable', 'usable', 'usable']);
	assert.equal(decoded, 1);
	const earlierIndex = inspection.candidates.findIndex(({ revision }) => revision === 0);
	const recovered = await createSoundscaperProjectRecoveryCopy(store, inspection, earlierIndex);
	assert.deepEqual(recovered.project.sources, earlier.project.sources);
	assert.deepEqual(recovered.project.clips, earlier.project.clips);
	assert.deepEqual(new Uint8Array(await canonicalMediaContentBlob(await store.loadMediaAsset(earlier.source.storageKey)).arrayBuffer()),
		new Uint8Array(await first.arrayBuffer()));
	const load = store.loadMediaAsset.bind(store);
	let timingReads = 0;
	const changed = new Blob([new Uint8Array(earlier.timing.bytes.byteLength)]);
	context.mock.method(store, 'loadMediaAsset', async (...args: Parameters<typeof load>) => {
		if (args[0] === earlier.timing.reference.storageKey && ++timingReads === earlierIndex + 1) return changed;
		return await load(...args);
	});
	const afterChange = await inspectSoundscaperProjectRecovery(store, earlier.project.id);
	assert.deepEqual(afterChange.candidates.map(({ status }) => status), ['usable', 'usable', 'repairable']);
});

async function cameraWithFrames(frames: number): Promise<Blob> {
	const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(unequalAvPreviewFixture(2)) });
	try {
		const track = await input.getPrimaryVideoTrack();
		assert.ok(track);
		const packet = await new EncodedPacketSink(track).getFirstPacket();
		const decoderConfig = await track.getDecoderConfig();
		assert.ok(packet && decoderConfig);
		const target = new BufferTarget();
		const output = new Output({ target, format: new Mp4OutputFormat() });
		const encoder = new EncodedVideoPacketSource('avc');
		output.addVideoTrack(encoder, { frameRate: CAMERA_RATE.num });
		await output.start();
		for (let index = 0; index < frames; index++) {
			await encoder.add(new EncodedPacket(packet.data, 'key', index / CAMERA_RATE.num, 1 / CAMERA_RATE.num, index),
				index === 0 ? { decoderConfig } : undefined);
		}
		encoder.close();
		await output.finalize();
		assert.ok(target.buffer);
		return new Blob([target.buffer], { type: 'video/mp4' });
	} finally { input.dispose(); }
}

async function camera() {
	const body = new Blob(['original video body'], { type: 'video/mp4' });
	const source = createVideoSource({ id: 'retained-camera', mimeType: 'video/mp4', width: 16, height: 16,
		sampleFrameCount: 1_600, sourceFrameCount: 1, frameRate: CAMERA_RATE, contentSha256: await digestMediaContent(body) });
	return { body, source };
}
