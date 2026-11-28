/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import test from 'node:test';
import { bindSoundscaperProjectRecovery } from '../src/soundscaper/editor-project-recovery-binding.ts';
import { withProjectOpenRecovery } from '../src/common/editor/controller/document/project-open-recovery.ts';
import { inspectSoundscaperProjectRecovery } from '../src/soundscaper/editor-project-recovery-service.ts';
import { readSoundscaperRecoveryAvailableMediaSources } from '../src/soundscaper/editor-project-recovery-media.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { RecordingRecoveryJournalRepository } from '../src/common/editor/storage/recording-recovery-journal-repository.ts';
import { createOrdinaryRecordingRecoveryService } from '../src/common/editor/controller/recording/internal/ordinary-recording-recovery-service.ts';
import { deferred } from './helpers/async-test-control.ts';

test('the retired Soundscaper recovery evidence module is absent', async () => {
	await assert.rejects(access(new URL('../src/soundscaper/editor-project-recovery-evidence.ts', import.meta.url)), { code: 'ENOENT' });
});

test('activation failure retries the published recovery copy without publishing a second copy', async (context) => {
	const store = createSoundscaperProjectStore({ indexedDB: null, preferOpfs: false });
	context.after(async () => { await store.close(); });
	const original = createSoundscaperProject({ id: 'binding-original', title: 'Original' });
	await store.saveProject(original);
	const saved = await store.loadProject(original.id);
	const before = (await store.listProjectRecoverySummaries()).length;
	const failure = new Error('Project activation interrupted.');
	const opened: string[] = [];
	const binding = bindSoundscaperProjectRecovery(store, (project) => {
		opened.push(project.id);
		if (opened.length === 1) throw failure;
	});
	const inspection = await binding.inspect(original.id);
	await assert.rejects(binding.recover(inspection, 0), (error) => error === failure);
	assert.equal((await store.listProjectRecoverySummaries()).length, before + 1);
	const result = await binding.recover(inspection, 0);
	assert.deepEqual(opened, [result.project.id, result.project.id]);
	assert.equal((await store.listProjectRecoverySummaries()).length, before + 1);
	assert.notEqual(result.project.id, original.id);
	assert.deepEqual(await store.loadProject(original.id), saved);
});

test('concurrent recovery and activation requests join one publication and one opening', async (context) => {
	const store = createSoundscaperProjectStore({ indexedDB: null, preferOpfs: false });
	context.after(async () => { await store.close(); });
	const original = createSoundscaperProject({ id: 'binding-concurrent-original' });
	await store.saveProject(original);
	const before = (await store.listProjectRecoverySummaries()).length;
	const started = deferred<void>(), release = deferred<void>();
	let opens = 0;
	const binding = bindSoundscaperProjectRecovery(store, async () => {
		opens += 1; started.resolve(); await release.promise;
	});
	const inspection = await binding.inspect(original.id);
	const first = binding.recover(inspection, 0);
	const duplicate = binding.recover(inspection, 0);
	assert.equal(first, duplicate);
	const refusedCandidate = assert.rejects(binding.recover(inspection, 1), /different recovery candidate/u);
	await started.promise;
	assert.equal(opens, 1);
	assert.equal((await store.listProjectRecoverySummaries()).length, before + 1);
	release.resolve();
	const [result, repeated] = await Promise.all([first, duplicate, refusedCandidate]);
	assert.equal(result, repeated);
});

test('the shared recovery entry propagates blocked or unrelated failures', async () => {
	let inspections = 0;
	const inspect = async () => { inspections += 1; return null; };
	for (const name of ['AbortError', 'EditorDisposedError', 'EditorStoreClosedError', 'EditorStoreBlockedError',
		'EditorStoreVersionStaleError', 'SecurityError', 'NotAllowedError', 'InvalidStateError', 'QuotaExceededError']) {
		const failure = Object.assign(new Error(name), { name });
		await assert.rejects(withProjectOpenRecovery(() => { throw failure; }, inspect), (error) => error === failure);
	}
	assert.equal(inspections, 0);
	const failure = new Error('Audio engine unavailable.');
	await assert.rejects(withProjectOpenRecovery(() => { throw failure; }, inspect), (error) => error === failure);
	assert.equal(inspections, 1);
	const unavailable = new Error('The project database is unavailable.');
	await assert.rejects(withProjectOpenRecovery(() => { throw failure; }, async () => { throw unavailable; }), (error) => error === unavailable);
});

test('inspection distinguishes a damaged current document from the retained usable revision', async context => {
	const store = createSoundscaperProjectStore({ indexedDB: null, preferOpfs: false });
	context.after(async () => { await store.close(); });
	const project = createSoundscaperProject({ id: 'startup-evidence' });
	const current = { key: 'current', kind: 'current' as const, revision: 0, project };
	const retained = { ...current, key: 'retained', kind: 'revision' as const };
	const malformed = { ...current, project: { ...project, tracks: null } };
	const cases = [
		{ rows: [current, retained], expected: ['usable', 'usable'] },
		{ rows: [malformed, retained], expected: ['repairable', 'usable'] },
		{ rows: [retained], expected: ['usable'] },
	];
	for (const { rows, expected } of cases) {
		store.readProjectRecoveryCandidates = () => Promise.resolve(rows);
		const inspected = await inspectSoundscaperProjectRecovery(store, project.id);
		assert.deepEqual(inspected.candidates.map(candidate => candidate.status), expected);
	}
});

test('recovery inspection reports lost or corrupt PCM and retains healthy media', async (context) => {
	for (const condition of ['missing', 'corrupt', 'healthy']) {
		const store = createSoundscaperProjectStore({ indexedDB: null, preferOpfs: false });
		context.after(async () => { await store.close(); });
		const source = createAudioSource({ id: `startup-${condition}-source`, frameCount: 4, sampleRate: 48_000, channelCount: 1 });
		const clip = createAudioClip({ id: `startup-${condition}-clip`, sourceId: source.id, durationFrames: 4 });
		const project = createSoundscaperProject({ id: `startup-${condition}`, sources: [source], clips: [clip],
			tracks: [createAudioTrack({ id: `startup-${condition}-track`, clipIds: [clip.id] })] });
		if (condition !== 'missing') await store.writeAudioBuffer(source.id, {
			sampleRate: 48_000, numberOfChannels: 1, length: 4,
			getChannelData: () => Float32Array.of(0.125, 0.25, 0.375, 0.5),
		}, source);
		await store.saveProject(project);
		if (condition === 'corrupt') {
			const chunk = [...store.memory.sourceChunks.values()][0] as { channels: ArrayBuffer[] };
			chunk.channels[0] = new ArrayBuffer(0);
		}
		const binding = bindSoundscaperProjectRecovery(store, () => undefined);
		const inspection = await binding.inspect(project.id);
		assert.equal(inspection.candidates[0]?.status, condition === 'healthy' ? 'usable' : 'repairable', condition);
		if (condition !== 'healthy') {
			const result = await binding.recover(inspection, 0);
			assert.equal(result.project.clips.length, 0);
			assert.equal(result.project.sources.length, 0);
			assert.deepEqual(await store.loadProject(project.id), project);
		}
	}
});

test('startup media inspection propagates storage, permission and cancellation failures instead of declaring audio missing', async (context) => {
	const store = createSoundscaperProjectStore({ indexedDB: null, preferOpfs: false });
	context.after(async () => { await store.close(); });
	const source = createAudioSource({ id: 'startup-blocked-source', frameCount: 4, sampleRate: 48_000, channelCount: 1 });
	const clip = createAudioClip({ id: 'startup-blocked-clip', sourceId: source.id, durationFrames: 4 });
	const project = createSoundscaperProject({ id: 'startup-blocked-media', sources: [source], clips: [clip],
		tracks: [createAudioTrack({ id: 'startup-blocked-track', clipIds: [clip.id] })] });
	await store.saveProject(project);
	for (const failure of [new DOMException('Permission denied', 'SecurityError'), new DOMException('Quota exhausted', 'QuotaExceededError'),
		Object.assign(new Error('Blocked by another tab'), { name: 'EditorStoreBlockedError' }), new DOMException('Cancelled', 'AbortError'),
		new Error('Origin-private audio storage is unavailable.')]) {
		const blocked = { getSourceMetadata: () => Promise.resolve(source),
			async *readSourceChunks() { yield* []; throw failure; } };
		await assert.rejects(readSoundscaperRecoveryAvailableMediaSources(blocked, project), (error) => error === failure);
	}
});

test('repairing a damaged project reconnects its durable recording checkpoints to the recovery copy', async (context) => {
	const store = createSoundscaperProjectStore({ indexedDB: null, preferOpfs: false });
	context.after(async () => { await store.close(); });
	const track = createAudioTrack({ id: 'binding-recording-track', clipIds: [] });
	const original = createSoundscaperProject({ id: 'binding-recording-original', tracks: [track] });
	await store.saveProject(original);
	const saved = await store.loadProject(original.id);
	assert.ok(saved);
	const source = createAudioSource({ id: 'binding-recording-checkpoint', frameCount: 4, sampleRate: 48_000, channelCount: 1 });
	await store.writeAudioBuffer(source.id, {
		sampleRate: 48_000, numberOfChannels: 1, length: 4,
		getChannelData: () => Float32Array.of(0.125, 0.25, 0.375, 0.5),
	}, source);
	const repository = new RecordingRecoveryJournalRepository(store.analysisRepository);
	let journal = await repository.create(original.id, 'binding-interrupted-capture', saved);
	const destination = { trackId: track.id, startFrame: 120_000, sourceOffsetFrames: 2, sampleRate: 48_000, selection: null };
	journal = await repository.addLane(journal, 'binding-microphone', destination);
	journal = await repository.append(journal, 'binding-microphone', { sourceId: source.id, frameStart: 0, frameCount: 4, metadata: source });
	const corrupted = { ...saved, tracks: [{ ...track, gain: -999 }] };
	store.memory.projects.set(original.id, corrupted);
	await assert.rejects(store.loadProject(original.id));
	const originalCandidates = await store.readProjectRecoveryCandidates(original.id);
	let activeProjectId: string | null = null;
	const binding = bindSoundscaperProjectRecovery(store, (project) => { activeProjectId = project.id; });
	const inspection = await binding.inspect(original.id);
	const result = await binding.recover(inspection, 0);
	assert.equal(activeProjectId, result.project.id);
	assert.equal(result.project.tracks[0]?.id, track.id);
	const reconnected = await repository.load(result.project.id);
	assert.ok(reconnected);
	assert.equal(reconnected.id, journal.id);
	assert.deepEqual(reconnected.base, result.project);
	assert.deepEqual(reconnected.lanes, journal.lanes);
	assert.deepEqual(await repository.load(original.id), journal);
	assert.deepEqual(store.memory.projects.get(original.id), corrupted);
	assert.deepEqual(await store.readProjectRecoveryCandidates(original.id), originalCandidates);
	const restartedRecording = createOrdinaryRecordingRecoveryService({
		repository, getProjectId: () => activeProjectId, assertWritable: () => undefined,
		loadProject: (projectId) => store.loadProject(projectId),
		prepareTarget: () => assert.fail('Inspection must not publish recording audio.'),
		saveIfCurrent: () => assert.fail('Inspection must not publish project state.'),
		publish: () => assert.fail('Inspection must not activate project state.'),
		restoreProject: () => assert.fail('Inspection must not activate project state.'),
		isPublished: () => false,
		deleteSource: () => assert.fail('Inspection must not delete checkpoint audio.'),
	});
	const pending = await restartedRecording.inspect(result.project.id);
	assert.equal(pending?.checkpointCount, 1);
	const pcm: number[] = [];
	for await (const chunk of store.readSourceChunks(source.id)) pcm.push(...chunk.channels[0]!);
	assert.deepEqual(pcm, [0.125, 0.25, 0.375, 0.5]);
});
