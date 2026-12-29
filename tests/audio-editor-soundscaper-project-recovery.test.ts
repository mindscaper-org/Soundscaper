/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import { createHash } from 'node:crypto';
import test from 'node:test';

import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore, createSoundscaperProjectStore } from '../src/soundscaper/editor-project-store.ts';
import {
	createAudioClip, createAudioSource, createAudioTrack, createVideoClip, createVideoSource, createVideoTrack,
} from '../src/common/editor/project-media-factory.ts';
import { inspectSoundscaperProjectRecovery, createSoundscaperProjectRecoveryCopy } from '../src/soundscaper/editor-project-recovery-service.ts';
import { repairSoundscaperProject } from '../src/soundscaper/editor-project-recovery-repair.ts';
import { ProjectCommittedMaintenanceError } from '../src/common/editor/storage/project-committed-maintenance-error.ts';
import { SoundscaperDesktopProjectLibraryCommittedError } from '../src/soundscaper/desktop-project-library-renderer-catalog.ts';
import { createAssistanceTtsScriptBodyPublicationV1 } from '../src/common/editor/assistance/tts-script-body-publication-v1.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { readSoundscaperRecoveryAvailableMediaSources } from '../src/soundscaper/editor-project-recovery-media.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { createSoundscaperEditorCore } from '../src/soundscaper/editor-core.ts';
import { createSoundscaperProjectRuntimeSelection } from '../src/soundscaper/editor-project-runtime-selection.ts';
import { createMemoryEngine } from './helpers/audio-editor-controller-harness.js';
import { createMemoryFfmpeg } from './helpers/audio-editor-controller-fixtures.js';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

const NOW = '2026-10-08T12:00:00.000Z';

function fixture(id: string) {
	const source = createAudioSource({ id: `${id}-source`, frameCount: 4, sampleRate: 48_000, channelCount: 1 });
	const clip = createAudioClip({ id: `${id}-clip`, sourceId: source.id, durationFrames: 4 });
	const track = createAudioTrack({ id: `${id}-track`, clipIds: [clip.id] });
	return createSoundscaperProject({ id, now: NOW, sampleRate: 48_000, sources: [source], clips: [clip], tracks: [track] });
}

test('recovery keeps legacy model WAV identities only when stored PCM reconstructs exact reviewed audio', async context => {
	const store = createSoundscaperProjectStore({ indexedDB: null, preferOpfs: false });
	context.after(async () => { await store.close(); });
	const enhancement = createFixtureArray(6, (channel) => Float32Array.of(0.5 - channel / 16, -0, -0.25, 0));
	const speech = [Float32Array.of(32767 / 32768, -1, 0, 0.5)];
	const waveIdentity = (channels: Float32Array[], sampleRate: number, float: boolean) => {
		const wav = encodeWav(channels, { sampleRate, float, bitDepth: float ? 32 : 16, dither: false });
		return { byteLength: wav.length, contentSha256: createHash('sha256').update(wav).digest('hex') };
	};
	const effectIdentity = waveIdentity(enhancement, 48_000, true);
	const effect = createAudioSource({ id: 'legacy-enhanced', frameCount: 4, sampleRate: 48_000,
		originalSampleRate: 48_000, channelCount: 6, chunkFrames: 2, mimeType: 'audio/wav',
		...effectIdentity, opaqueExtensions: { 'org.soundscaper.local-assistance-audio-v1': {
			version: 1, operation: 'speech-enhancement', slotId: 'enhanced-audio',
			outputClaim: { claimVersion: 1, claimId: '1'.repeat(40), jobId: '2'.repeat(40),
				role: 'enhanced-audio', mediaType: 'audio/wav', byteLength: effectIdentity.byteLength,
				sha256: effectIdentity.contentSha256 },
		} } });
	const generated = createAudioSource({ id: 'legacy-generated', frameCount: 4, sampleRate: 24_000,
		originalSampleRate: 24_000, channelCount: 1, chunkFrames: 2, mimeType: 'audio/wav',
		...waveIdentity(speech, 24_000, false) });
	const script = createAssistanceTtsScriptBodyPublicationV1({ assetId: 'legacy-speech-script',
		text: 'Saved speech', language: 'a', voiceId: 'af_heart', speed: 1,
		source: { sourceId: generated.id, sourceSha256: generated.contentSha256,
			sourceStartFrame: 0, sourceEndFrame: generated.frameCount },
		model: { modelId: 'kokoro-82m-v1.0', modelVersion: '1.0.0', artifactSha256s: ['a'.repeat(64)] },
		recipe: { id: 'kokoro-text-to-speech', version: 1 },
	});
	for (const [source, channels] of [[effect, enhancement], [generated, speech]] as const) {
		const writer = await store.beginSourceWrite(source.id, source);
		await writer.write(channels.map(channel => channel.subarray(0, 2)));
		await writer.write(channels.map(channel => channel.subarray(2)));
		await writer.commit({ sampleRate: source.sampleRate, channelCount: source.channelCount, chunkFrames: 2 });
	}
	const document = { id: 'recover-reviewed-waves', sources: [effect, generated], assistanceAssets: [script.reference] };
	const available = new Map<string, boolean>();
	assert.deepEqual(await readSoundscaperRecoveryAvailableMediaSources(store, document, available),
		new Set([effect.id, generated.id]));
	assert.deepEqual(await readSoundscaperRecoveryAvailableMediaSources(store, { ...document,
		sources: [{ ...effect, opaqueExtensions: {} }, generated], assistanceAssets: [],
	}, available), new Set(), 'an adjacent revision cannot reuse a WAV match without its own provenance');

	const read = store.readSourceChunks.bind(store);
	store.readSourceChunks = async function* (id, options) {
		for await (const chunk of read(id, options)) {
			const first = chunk.channels[0]!.slice();
			first[0] = id === generated.id ? first[0]! + 2 ** -22 : first[0]! + 0.01;
			yield { ...chunk, channels: [first, ...chunk.channels.slice(1)] };
		}
	};
	assert.deepEqual(await readSoundscaperRecoveryAvailableMediaSources(store, document), new Set());
});

void test('recovery reuses media checks only for the same stored audio generation', async context => {
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await store.close(); });
	const samples = Float32Array.of(0, 0.5, -0.5, 0.25);
	const packet = new DataView(new ArrayBuffer(4 + samples.byteLength));
	packet.setUint32(0, samples.length, true);
	for (const [index, sample] of samples.entries()) packet.setFloat32(4 + index * 4, sample, true);
	const source = createAudioSource({ id: 'stored-recovery-audio', frameCount: samples.length, channelCount: 1,
		sampleRate: 48_000, contentSha256: digestBytes(new Uint8Array(packet.buffer)) });
	const document = { id: 'stored-recovery-generations', sources: [source] };
	const absentMemo = new Map<string, boolean>();
	const verifiedMemo = new Map<string, boolean>();
	const inspect = (revision: number, memo: Map<string, boolean>) => readSoundscaperRecoveryAvailableMediaSources(store, { ...document, revision }, memo);
	const stream = store.readSourceChunks.bind(store);
	let reads = 0;
	store.readSourceChunks = (id, options) => { reads += 1; return stream(id, options); };
	const publish = async (pcm: Float32Array) => {
		const writer = await store.beginSourceWrite(source.storageKey, source);
		await writer.write([pcm]);
		return await writer.commit();
	};

	const absent = await inspect(0, absentMemo);
	const first = await publish(samples);
	const appeared = await inspect(1, absentMemo);
	const verified = await inspect(1, verifiedMemo);
	const unchanged = await inspect(2, verifiedMemo);
	assert.equal(await store.discardSourceIfCurrent(first), true);
	const changed = await publish(Float32Array.of(0, 0.5, 0.5, 0.25));
	assert.notEqual(changed.sourceToken, first.sourceToken);
	const replaced = await inspect(3, verifiedMemo);
	assert.equal(await store.discardSourceIfCurrent(changed), true);
	const deleted = await inspect(4, verifiedMemo);
	await publish(samples);
	const restored = await inspect(5, verifiedMemo);

	const available = new Set([source.id]);
	assert.deepEqual({ absent, appeared, verified, unchanged, replaced, deleted, restored }, {
		absent: new Set(), appeared: available, verified: available, unchanged: available,
		replaced: new Set(), deleted: new Set(), restored: available,
	});
	assert.equal(reads, 4);
});

test('repair retains valid audio and drops missing clips, broken effects and dangling state', () => {
	const original = fixture('repair');
	const corrupt = structuredClone(original) as unknown as Record<string, unknown>;
	const tracks = corrupt.tracks as Record<string, unknown>[];
	tracks[0]!.effects = [{ id: 'broken', type: 'parametric-eq', parameters: null }];
	tracks[0]!.clipIds = ['repair-clip', 'absent'];
	corrupt.selection = { ...(corrupt.selection as object), clipIds: ['absent'] };
	corrupt.metadata = { malformed: true };
	const repaired = repairSoundscaperProject(corrupt, new Set(['repair-source']));
	validateSoundscaperProject(repaired.project);
	assert.equal(repaired.project.clips.length, 1);
	assert.equal(repaired.project.sources.length, 1);
	assert.deepEqual(repaired.project.tracks[0]?.clipIds, ['repair-clip']);
	assert.deepEqual(repaired.project.tracks[0]?.effects, []);
	assert.ok(repaired.changes.some(({ path }) => path.includes('effects')));
	assert.deepEqual((corrupt.tracks as Record<string, unknown>[])[0]!.clipIds, ['repair-clip', 'absent']);
});

test('repair retains the first usable effect for each ID and reports the discarded slots', () => {
	const original = fixture('repair-effects');
	const corrupt = structuredClone(original);
	const effects = [
		{ id: 'later', enabled: false },
		{ id: 'first', type: 'gain', enabled: true, params: { gainDb: 2 } },
		{ id: 'first', type: 'gain', enabled: false, params: { gainDb: 3 } },
		{ id: 'later', type: 'gain', enabled: true, params: { gainDb: 4 } },
	];
	const repaired = repairSoundscaperProject({ ...corrupt, tracks: [{ ...corrupt.tracks[0], effects }] }, new Set(['repair-effects-source']));
	assert.deepEqual(repaired.project.tracks[0]?.effects, [effects[1], effects[3]]);
	assert.deepEqual(repaired.changes.filter(({ reasonCode }) => reasonCode === 'effect-removed').map(({ path }) => path), [
		'tracks[0].effects[0]', 'tracks[0].effects[2]',
	]);
});

test('recovery validates the exact PCM bits of offset channel views', async () => {
	const channel = Float32Array.of(99, -0, 0.25, 99).subarray(1, 3);
	const bytes = Buffer.alloc(12);
	bytes.writeUInt32LE(2);
	bytes.writeFloatLE(-0, 4);
	bytes.writeFloatLE(0.25, 8);
	const source = { kind: 'audio', id: 'pcm-bits', sampleRate: 48_000, frameCount: 2, channelCount: 1,
		contentSha256: createHash('sha256').update(bytes).digest('hex') };
	const store = {
		getSourceMetadata: async () => source,
		async *readSourceChunks() { yield { index: 0, frames: 2, channels: [channel] }; },
	};
	const project = { id: 'exact-pcm-bits', sources: [source] };
	assert.deepEqual(await readSoundscaperRecoveryAvailableMediaSources(store, project), new Set([source.id]));
	channel[0] = 0;
	assert.deepEqual(await readSoundscaperRecoveryAvailableMediaSources(store, project), new Set());
});

test('repair refuses foreign or newer schemas and removes media that cannot be read', () => {
	const original = fixture('missing');
	assert.throws(() => repairSoundscaperProject({ ...original, schemaFamily: 'framescaper' }, new Set()));
	assert.throws(() => repairSoundscaperProject({ ...original, schemaVersion: 99 }, new Set()));
	const repaired = repairSoundscaperProject(original, new Set());
	validateSoundscaperProject(repaired.project);
	assert.equal(repaired.project.sources.length, 0);
	assert.equal(repaired.project.clips.length, 0);
	assert.ok(repaired.changes.some(({ path }) => path.startsWith('sources')));
});

test('repair resets a malformed track control while retaining its identity and valid timeline audio', () => {
	const original = fixture('repair-control');
	const corrupt = structuredClone(original) as unknown as Record<string, unknown>;
	(corrupt.tracks as Record<string, unknown>[])[0]!.gain = -999;
	const repaired = repairSoundscaperProject(corrupt, new Set(['repair-control-source']));
	validateSoundscaperProject(repaired.project);
	assert.equal(repaired.project.tracks[0]?.id, original.tracks[0]?.id);
	assert.equal(repaired.project.clips[0]?.id, original.clips[0]?.id);
	assert.equal(repaired.project.tracks[0]?.gain, 1);
	assert.ok(repaired.changes.some(({ path }) => path.includes('gain')));
});

for (const state of ['selection', 'view'] as const) test(`repair preserves ${state} for surviving tracks after another track is discarded`, () => {
	const base = fixture(`recover-${state}`);
	const kept = base.tracks[0]!;
	const discarded = createAudioTrack({ id: 'discarded-track' });
	const original = createSoundscaperProject({ ...base, mixer: undefined, sequences: undefined,
		tracks: [kept, discarded],
		selection: { startFrame: 1, endFrame: 3, trackIds: [kept.id, discarded.id], clipIds: [base.clips[0]!.id] },
		view: { ...base.view, scrollFrame: 17, zoom: 2, selectedTrackIds: [kept.id, discarded.id] },
	});
	const damaged = structuredClone(original) as unknown as Record<string, unknown>;
	(damaged.tracks as Record<string, unknown>[])[1]!.type = 'invalid-track-type';
	const repair = repairSoundscaperProject(damaged, new Set([base.sources[0]!.id]));
	assert.deepEqual(repair.project.tracks.map(({ id }) => id), [kept.id]);
	if (state === 'selection') {
		assert.deepEqual(repair.project.selection, { ...original.selection, trackIds: [kept.id] });
	} else {
		assert.deepEqual(repair.project.view, { ...original.view, selectedTrackIds: [kept.id] });
	}
});

test('repair preserves valid bin media, folder routing and mixer automation through damaged metadata', () => {
	const base = fixture('repair-graph');
	const original = createSoundscaperProject({
		...base, mixer: undefined, primarySequenceId: 'graph-sequence',
		trackFolders: [{ id: 'dialogue', name: 'Dialogue' }],
		sequences: [{ id: 'graph-sequence', trackNodes: [
			{ kind: 'folder', id: 'dialogue', parentFolderId: null },
			{ kind: 'track', id: 'repair-graph-track', parentFolderId: 'dialogue' },
		] }],
		projectBin: { clips: [createAudioClip({ id: 'graph-bin', sourceId: 'repair-graph-source', durationFrames: 4 })] },
		automationLanes: [{
			id: 'group-gain', address: { kind: 'strip', strip: { kind: 'mixer-node', id: 'dialogue' }, parameterId: 'gain' },
			timebase: 'absolute-samples', points: [{ id: 'group-start', position: 0, value: 0.5 }], segments: [],
		}],
	});
	const corrupt = { ...structuredClone(original), metadata: { malformed: true } };
	const repaired = repairSoundscaperProject(corrupt, new Set(['repair-graph-source']));
	validateSoundscaperProject(repaired.project);
	assert.deepEqual(repaired.project.projectBin, original.projectBin);
	assert.deepEqual(repaired.project.trackFolders, original.trackFolders);
	assert.deepEqual(repaired.project.sequences, original.sequences);
	assert.deepEqual(repaired.project.mixer, original.mixer);
	assert.deepEqual(repaired.project.automationLanes, original.automationLanes);
	const brokenMixer = structuredClone(corrupt);
	(brokenMixer.mixer.groups as unknown as Record<string, unknown>[])[0]!.gain = -999;
	const rebuiltMixer = repairSoundscaperProject(brokenMixer, new Set(['repair-graph-source']));
	assert.deepEqual(rebuiltMixer.project.trackFolders, original.trackFolders);
	assert.deepEqual(rebuiltMixer.project.sequences, original.sequences);
	assert.deepEqual(rebuiltMixer.project.automationLanes, original.automationLanes);
});

test('recovery bypasses corrupt current loading, restores retained revision as a copy, and rejects forged receipts', async (context) => {
	const store = createSoundscaperProjectStore({ indexedDB: null, preferOpfs: false });
	context.after(async () => { await store.close(); });
	const good = createSoundscaperProject({ id: 'recovery-history', title: 'Saved work', now: NOW });
	await store.saveProject(good);
	const corrupt = { ...good, revision: 2, tracks: 'broken' };
	store.memory.projects.set(good.id, corrupt);
	await assert.rejects(store.loadProject(good.id));
	const inspection = await inspectSoundscaperProjectRecovery(store, good.id);
	const usableIndex = inspection.candidates.findIndex(({ status }) => status === 'usable');
	assert.ok(usableIndex >= 0);
	const result = await createSoundscaperProjectRecoveryCopy(store, inspection, usableIndex);
	validateSoundscaperProject(result.project);
	assert.notEqual(result.project.id, good.id);
	assert.equal(result.project.revision, 0);
	assert.deepEqual(store.memory.projects.get(good.id), corrupt);
	assert.ok(await store.loadProject(result.project.id));
	await assert.rejects(createSoundscaperProjectRecoveryCopy(store, { ...inspection }, usableIndex), /inspection/iu);
});

test('healthy project listing survives a damaged sibling while raw summaries still include it', async (context) => {
	const store = createSoundscaperProjectStore({ indexedDB: null, preferOpfs: false });
	context.after(async () => { await store.close(); });
	const good = createSoundscaperProject({ id: 'recovery-healthy', now: NOW });
	await store.saveProject(good);
	store.memory.projects.set('recovery-broken', { id: 'recovery-broken', title: null, schemaFamily: 'soundscaper', schemaVersion: 1 });
	assert.ok((await store.listProjects()).some(({ id }) => id === good.id));
	assert.ok((await store.listProjectRecoverySummaries()).some(({ id }) => id === 'recovery-broken'));
});

void test('concurrent recovery of one inspection publishes one copy', async context => {
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await store.close(); });
	const original = createSoundscaperProject({ id: 'concurrent-recovery', now: NOW });
	await store.saveProject(original);
	const inspection = await inspectSoundscaperProjectRecovery(store, original.id);
	assert.deepEqual(inspection.candidates.map(candidate => candidate.status), ['usable', 'usable']);
	const first = createSoundscaperProjectRecoveryCopy(store, inspection, 0);
	const joined = createSoundscaperProjectRecoveryCopy(store, inspection, 0);
	const other = createSoundscaperProjectRecoveryCopy(store, inspection, 1).then(result => result, (error: unknown) => error);
	const [created, shared, refused] = await Promise.all([first, joined, other]);
	assert.deepEqual(shared, created);
	assert.ok(refused instanceof Error);
	assert.match(refused.message, /different recovery candidate/u);
	assert.deepEqual((await store.listProjects()).map(({ id }) => id).sort(), [original.id, created.project.id].sort());
	assert.deepEqual(await store.loadProject(original.id), original);
	await assert.rejects(createSoundscaperProjectRecoveryCopy(store, inspection, 0), /current recovery inspection/u);
});

test('recovery retains one committed copy when browser or native maintenance fails after publication', async (context) => {
	for (const native of [false, true]) {
		const store = createSoundscaperProjectStore({ indexedDB: null, preferOpfs: false });
		context.after(async () => { await store.close(); });
		const original = createSoundscaperProject({ id: `recovery-committed-${String(native)}`, now: NOW });
		await store.saveProject(original);
		const inspection = await inspectSoundscaperProjectRecovery(store, original.id);
		const create = store.createProjectIfAbsent.bind(store);
		let publications = 0;
		store.createProjectIfAbsent = async (copy) => {
			publications += 1;
			const committed = await create(copy);
			assert.ok(committed);
			if (native) throw new SoundscaperDesktopProjectLibraryCommittedError('publication', copy.id, new Error('Shadow unavailable'));
			throw new ProjectCommittedMaintenanceError(committed, new Error('Revision maintenance unavailable'));
		};
		const result = await createSoundscaperProjectRecoveryCopy(store, inspection, 0);
		assert.equal(publications, 1);
		assert.notEqual(result.project.id, original.id);
		assert.deepEqual(await store.loadProject(result.project.id), result.project);
		assert.deepEqual(await store.loadProject(original.id), original);
	}
});

test('an indeterminate native publication retry resolves the same copy without publishing again', async (context) => {
	const store = createSoundscaperProjectStore({ indexedDB: null, preferOpfs: false });
	context.after(async () => { await store.close(); });
	const original = createSoundscaperProject({ id: 'recovery-indeterminate', now: NOW });
	await store.saveProject(original);
	const inspection = await inspectSoundscaperProjectRecovery(store, original.id);
	const create = store.createProjectIfAbsent.bind(store);
	const read = store.readProjectRecoveryCandidates.bind(store);
	let verificationUnavailable = true;
	let publications = 0;
	store.readProjectRecoveryCandidates = async (id) => {
		if (id !== original.id && verificationUnavailable) throw new Error('Catalog temporarily unavailable');
		return read(id);
	};
	store.createProjectIfAbsent = async (copy) => {
		publications += 1;
		await create(copy);
		throw new SoundscaperDesktopProjectLibraryCommittedError('publication', copy.id, new Error('Shadow unavailable'));
	};
	await assert.rejects(createSoundscaperProjectRecoveryCopy(store, inspection, 0), /indeterminate/iu);
	await assert.rejects(createSoundscaperProjectRecoveryCopy(store, inspection, 1), /retry the same recovery/iu);
	verificationUnavailable = false;
	const result = await createSoundscaperProjectRecoveryCopy(store, inspection, 0);
	assert.equal(publications, 1);
	assert.ok(await store.loadProject(result.project.id));
	assert.deepEqual(await store.loadProject(original.id), original);
});

test('recovery validates PCM under its storage key and preserves the shared original body', async (context) => {
	const store = createSoundscaperProjectStore({ indexedDB: null, preferOpfs: false });
	context.after(async () => { await store.close(); });
	const original = fixture('recovery-storage-key');
	const source = { ...original.sources[0]!, storageKey: 'separate-pcm-key' };
	const project = createSoundscaperProject({ ...original, sources: [source] });
	await store.writeAudioBuffer(source.storageKey, {
		sampleRate: 48_000, numberOfChannels: 1, length: 4,
		getChannelData: () => Float32Array.of(0.125, 0.25, 0.375, 0.5),
	}, source);
	await store.saveProject(project);
	const inspection = await inspectSoundscaperProjectRecovery(store, project.id);
	assert.equal(inspection.candidates[0]!.status, 'usable');
	const restored = await createSoundscaperProjectRecoveryCopy(store, inspection, 0);
	assert.equal(restored.project.clips.length, 1);
	assert.equal(restored.project.sources[0]?.storageKey, source.storageKey);
	assert.ok(await store.getSourceMetadata(source.storageKey));
	assert.ok(await store.loadProject(project.id));
});

test('recovery cannot bind clips to an unreadable source that repeats another source ID', async context => {
	const store = createSoundscaperProjectStore({ indexedDB: null, preferOpfs: false });
	context.after(async () => { await store.close(); });
	const conflicting = createAudioSource({ id: 'conflicting-source', frameCount: 2, sampleRate: 48_000, channelCount: 1 });
	const intact = createAudioSource({ id: 'intact-source', frameCount: 2, sampleRate: 48_000, channelCount: 1 });
	const clips = [conflicting, intact].map((source, index) => createAudioClip({
		id: `${source.id}-clip`, sourceId: source.id, durationFrames: 2, timelineStartFrame: index * 2,
	}));
	const project = createSoundscaperProject({ id: 'ambiguous-recovery-sources', sources: [conflicting, intact], clips,
		tracks: [createAudioTrack({ id: 'source-recovery', clipIds: clips.map(({ id }) => id) })] });
	for (const source of [conflicting, intact]) {
		const writer = await store.beginSourceWrite(source.storageKey, source);
		await writer.write([Float32Array.of(0.25, 0.5)]);
		await writer.commit();
	}
	await store.saveProject(project);
	const damaged = { ...project, sources: [{ ...conflicting, storageKey: 'missing-original' }, conflicting, intact, intact] };
	store.memory.projects.set(project.id, damaged);
	const inspection = await inspectSoundscaperProjectRecovery(store, project.id);
	assert.equal(inspection.candidates[0]?.status, 'repairable');
	const restored = await createSoundscaperProjectRecoveryCopy(store, inspection, 0);
	assert.deepEqual(restored.project.sources.map(source => source.storageKey), [intact.storageKey]);
	assert.deepEqual(restored.project.clips.map(clip => clip.sourceId), [intact.id]);
	assert.ok(restored.changes.filter(change => change.reason.includes('ambiguous source ID')).length === 2);
	assert.deepEqual(store.memory.projects.get(project.id), damaged);
});

void test('recovery validates linked video geometry independently for each retained candidate', async context => {
	const body = new Blob(['linked original'], { type: 'video/mp4' });
	const store = createSoundscaperProjectStore({ indexedDB: null, preferOpfs: false,
		linkedVideoOriginalPort: { load: () => ({ blob: body, locatorRevision: 'linked_revision_000001' }) } });
	context.after(async () => { await store.close(); });
	const video = createVideoSource({ id: 'camera', mimeType: 'video/mp4', width: 16, height: 16,
		sampleFrameCount: 1_600, sourceFrameCount: 1, frameRate: { num: 30, den: 1 } });
	const current = createSoundscaperProject({ id: 'retained-video-shape', revision: 1, sources: [video], now: NOW });
	const earlier = { ...current, revision: 0, sources: [{ ...video, width: 32 }] };
	await store.bindLinkedVideoOriginal(current.id, video, 'camera_locator_0000001', { expectedSnapshot: body });
	const read = store.resolveLinkedVideoOriginal.bind(store);
	let reads = 0;
	store.resolveLinkedVideoOriginal = async (...args) => { reads++; return read(...args); };
	store.readProjectRecoveryCandidates = async () => [
		{ key: 'current', kind: 'current', revision: 1, project: current },
		{ key: 'same-shape', kind: 'revision', revision: 1, project: current },
		{ key: 'different-shape', kind: 'revision', revision: 0, project: earlier },
	];
	const inspection = await inspectSoundscaperProjectRecovery(store, current.id);
	assert.deepEqual(inspection.candidates.map(candidate => candidate.status), ['usable', 'usable', 'unrecoverable']);
	assert.match(inspection.candidates[2]?.error ?? '', /binding does not match/u);
	assert.equal(reads, 3, 'each candidate checks current linked custody, including identical documents');
});

void test('recovery omits a missing stored video body and retains a readable linked original', async context => {
	const bytes = new TextEncoder().encode('original camera media');
	const blob = new Blob([bytes], { type: 'video/mp4' });
	const store = createSoundscaperProjectStore({ indexedDB: null, preferOpfs: false,
		linkedVideoOriginalPort: { load: () => ({ blob, locatorRevision: 'camera_revision_000001' }) },
	});
	context.after(async () => { await store.close(); });
	const initial = fixture('missing-stored-video');
	const rate = { num: 30, den: 1 };
	const [linked, missing] = ['recovery-linked-camera', 'recovery-missing-camera'].map(id => createVideoSource({
		id, mimeType: 'video/mp4', width: 16, height: 16, sampleFrameCount: 1_600, sourceFrameCount: 1,
		frameRate: rate, contentSha256: digestBytes(bytes),
	}));
	assert.ok(linked && missing);
	const clips = [linked, missing].map((source, index) => createVideoClip({
		id: `${source.id}-clip`, sourceId: source.id, sequenceId: initial.primarySequenceId,
		sequenceStartFrame: index, sequenceFrameCount: 1, sourceInFrame: 0, sourceFrameCount: 1,
	}, { projectSampleRate: 48_000, sequence: { id: initial.primarySequenceId, rate }, source }));
	const videoTrack = createVideoTrack({ id: 'camera-track', clipIds: clips.map(clip => clip.id) });
	const project = createSoundscaperProject({ ...initial, mixer: undefined, sequences: undefined,
		sources: [...initial.sources, linked, missing], clips: [...initial.clips, ...clips], tracks: [...initial.tracks, videoTrack] });
	const audio = initial.sources[0]!;
	const writer = await store.beginSourceWrite(String(audio.storageKey), audio);
	await writer.write([Float32Array.of(0, 0.5, 0, -0.5)]);
	await writer.commit();
	await store.bindLinkedVideoOriginal(project.id, linked, 'retained_camera_locator_01', { expectedSnapshot: blob });
	for (const source of [linked, missing]) await store.writeMediaAsset(source.storageKey, blob);
	await store.saveProject(project);
	for (const source of [linked, missing]) {
		const record = store.memory.mediaAssets.get(source.storageKey);
		assert.ok(record && typeof record === 'object');
		store.memory.mediaAssets.set(source.storageKey, { ...record, blob: null });
		await assert.rejects(store.loadMediaAsset(source.storageKey), /local media asset is missing/u);
	}

	const inspection = await inspectSoundscaperProjectRecovery(store, project.id);
	assert.equal(inspection.candidates[0]?.status, 'repairable');
	const recovered = await createSoundscaperProjectRecoveryCopy(store, inspection, 0);
	assert.deepEqual(recovered.project.sources.map(source => source.id), [audio.id, linked.id]);
	assert.deepEqual(recovered.project.clips, project.clips.filter(clip => clip.sourceId !== missing.id));
	assert.ok(recovered.changes.some(change => change.path === 'sources[2]' && change.reasonCode === 'media-unavailable'));
	assert.deepEqual(await store.loadProject(project.id), project);
	const recoveredLinked = recovered.project.sources.find(source => source.id === linked.id);
	assert.ok(recoveredLinked?.kind === 'video' && recovered.project.id !== project.id);
	assert.equal(recoveredLinked.storageKey, linked.storageKey);
	const recoveredBinding = await store.resolveLinkedVideoOriginal(recovered.project.id, recoveredLinked);
	assert.equal(await recoveredBinding?.blob.text(), 'original camera media');
	await store.saveSetting('last-project-id', recovered.project.id);
	const runtime = createSoundscaperProjectRuntimeSelection();
	type Options = Parameters<typeof createSoundscaperEditorCore>[0];
	const controller = createSoundscaperEditorCore({
		locale: 'en', store, projectRuntime: runtime, sessionController: runtime.createSessionController(),
		engine: createMemoryEngine() as unknown as Options['engine'],
		ffmpeg: createMemoryFfmpeg() as unknown as Options['ffmpeg'],
	});
	try {
		await controller.ready;
		assert.equal(controller.project?.id, recovered.project.id);
		const initialPreview = controller.actions.video.getSourceVisualData(recoveredLinked.id, { sourceMonitor: true });
		assert.equal(initialPreview?.available, true);
		assert.ok(initialPreview.mediaUrl);
		assert.equal(await resolveObjectURL(initialPreview.mediaUrl)?.text(), 'original camera media');
		assert.equal(await initialPreview.sourceMonitorBlob?.text(), 'original camera media');
		const preview = await controller.actions.video.reloadSourceVisual(recoveredLinked.id);
		assert.ok(preview?.mediaUrl);
		assert.equal(await resolveObjectURL(preview.mediaUrl)?.text(), 'original camera media');
		const shown = controller.actions.video.getSourceVisualData(recoveredLinked.id, { sourceMonitor: true });
		assert.equal(shown?.mediaUrl, preview.mediaUrl);
		assert.equal(await shown?.sourceMonitorBlob?.text(), 'original camera media');

		const load = store.loadMediaAsset.bind(store);
		const failure = new Error('OPFS file temporarily unavailable');
		context.mock.method(store, 'loadMediaAsset', async (key: string) => {
			if (key === linked.storageKey) throw failure;
			return await load(key);
		});
		await assert.rejects(readSoundscaperRecoveryAvailableMediaSources(store, project), error => error === failure);
	} finally {
		await controller.dispose();
	}
});

test('history-only projects remain discoverable and stale recovery inspections cannot publish', async (context) => {
	const store = createSoundscaperProjectStore({ indexedDB: null, preferOpfs: false });
	context.after(async () => { await store.close(); });
	const project = createSoundscaperProject({ id: 'history-only-recovery' });
	await store.saveProject(project);
	store.memory.projects.delete(project.id);
	assert.ok((await store.listProjectRecoverySummaries()).some(({ id }) => id === project.id));
	const inspection = await inspectSoundscaperProjectRecovery(store, project.id);
	const entry = [...store.memory.revisions.entries()].find(([, row]) => (row as { projectId?: string }).projectId === project.id);
	assert.ok(entry);
	const row = entry[1] as Record<string, unknown>;
	store.memory.revisions.set(entry[0], { ...row, project: { ...(row.project as object), title: 'Changed externally' } });
	await assert.rejects(createSoundscaperProjectRecoveryCopy(store, inspection, 0), /changed/iu);
	assert.equal(store.memory.projects.has(project.id), false);
});
