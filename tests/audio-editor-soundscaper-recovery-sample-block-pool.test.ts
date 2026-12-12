/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperProjectRecoveryActions } from '../src/soundscaper/editor-project-recovery-service.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { assertPcmSamplesEqual } from './helpers/assert-pcm-samples.ts';

const SAMPLE_RATE = 48_000;
const FIRST_POOL = Float32Array.of(0.125, -0.5, 0.375, -0.25);
const SECOND_POOL = Float32Array.of(0.5, -0.125, 0.25, 0);
const PEER_PCM = Float32Array.of(-0, -0.25, 0.5, 0);
const BLOCKS = [[{ start: 0, frameCount: 2, poolStartFrame: 2 }, { start: 2, frameCount: 2, poolStartFrame: 0 }]];

for (const missing of [false, true]) {
	void test(`Recover Copy reopens Audacity shared-block audio with a ${missing ? 'missing' : 'healthy'} pool`, async context => {
		const { store, recovery, project, readPcm } = await setup(context);
		if (missing) {
			// Simulate a torn backing-source row after two complete source publications.
			// Ordinary source deletion correctly refuses a retained backing pool.
			await assert.rejects(store.deleteSource('first-pool'), /retained/u);
			assert.ok(store.memory.sources.delete('first-pool'));
			for (const key of ['first-sequence', 'edited-sequence']) {
				await assert.rejects(readPcm(key), /^Error: Copy-on-write source dependency first-pool is missing\.$/u);
			}
		}
		const inspection = await recovery.inspect(project.id);
		assert.deepEqual(inspection.candidates.map(candidate => candidate.status),
			missing ? ['repairable', 'repairable'] : ['usable', 'usable']);
		const repaired = await recovery.recover(inspection, 0);
		const reopened = await store.loadProject(repaired.project.id);
		assert.ok(reopened);
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(reopened.sources, missing ? project.sources.slice(2) : project.sources);
		assert.deepEqual(reopened.clips, missing ? project.clips.slice(2) : project.clips);
		assert.deepEqual(repaired.changes.filter(change => change.reasonCode === 'media-unavailable').map(change => change.path),
			missing ? ['sources[0]', 'sources[1]'] : []);
		if (!missing) {
			assertPcmSamplesEqual(await readPcm('first-sequence'), Float32Array.of(0.375, -0.25, 0.125, -0.5));
			assertPcmSamplesEqual(await readPcm('edited-sequence'), Float32Array.of(0.375, -0.25, -0.75, 0.25));
		}
		assertPcmSamplesEqual(await readPcm('second-sequence'), Float32Array.of(0.25, 0, 0.5, -0.125));
		assertPcmSamplesEqual(await readPcm('managed-peer'), PEER_PCM);
		assert.deepEqual(await store.loadProject(project.id), project);
	});
}

void test('a present sample-block pool still requires successful PCM reads', async context => {
	const { store, recovery, project } = await setup(context);
	const read = store.readSourceChunks.bind(store);
	let failure = new Error('Copy-on-write source dependency first-pool is missing.');
	store.readSourceChunks = async function* (key, options) {
		if (key === 'first-sequence') throw failure;
		yield* read(key, options);
	};
	assert.ok(await store.getSourceMetadata('first-pool'));
	const inspection = await recovery.inspect(project.id);
	assert.deepEqual(inspection.candidates.map(candidate => candidate.status), ['unrecoverable', 'unrecoverable']);
	await assert.rejects(recovery.recover(inspection, 0), /cannot be restored/u);
	failure = new Error('Incomplete sample-block backing PCM.');
	const unconfirmed = await recovery.inspect(project.id);
	assert.deepEqual(unconfirmed.candidates.map(candidate => candidate.status), ['unrecoverable', 'unrecoverable']);
	await assert.rejects(recovery.recover(unconfirmed, 0), /cannot be restored/u);
	failure = new DOMException('The backing PCM volume requires permission.', 'NotAllowedError');
	await assert.rejects(recovery.inspect(project.id), error => error === failure);
	assert.deepEqual(await store.listProjects().then(projects => projects.map(saved => saved.id)), [project.id]);
});

void test('Recover Copy retains exact healthy audio beside a sample-block range past the last pool packet', async context => {
	const { store, recovery, project, readPcm } = await setup(context, true);
	const sequence = store.memory.sources.get('first-sequence');
	assert.ok(sequence && typeof sequence === 'object');
	const pool = await store.getSourceMetadata('first-pool');
	assert.ok(pool);
	assert.deepEqual([pool.chunkFrames, pool.frameCount], [8, 4]);
	const blocks = [[{ start: 0, frameCount: 2, poolStartFrame: 3 }, { start: 2, frameCount: 2, poolStartFrame: 0 }]];
	assertPcmSamplesEqual(await readPcm('first-sequence'), Float32Array.of(0.375, -0.25, 0.125, -0.5));
	await assert.rejects(store.writeSampleBlockSource('unpublishable-range', 'first-pool', blocks,
		{ frameCount: 4, channelCount: 1, sampleRate: SAMPLE_RATE, chunkFrames: 2 }), /Invalid sample-block source range/u);
	store.memory.sources.set('first-sequence', { ...sequence, sampleBlockChannels: blocks });
	for (const key of ['first-sequence', 'edited-sequence']) {
		await assert.rejects(readPcm(key), /^Error: Incomplete sample-block backing PCM\.$/u);
	}
	assertPcmSamplesEqual(await readPcm('first-pool'), FIRST_POOL);
	const inspection = await recovery.inspect(project.id);
	assert.deepEqual(inspection.candidates.map(candidate => candidate.status), ['repairable', 'repairable']);
	const repaired = await recovery.recover(inspection, 0);
	const reopened = await store.loadProject(repaired.project.id);
	assert.ok(reopened);
	assert.notEqual(reopened.id, project.id);
	assert.deepEqual(reopened.sources, project.sources.slice(2));
	assert.deepEqual(reopened.clips, project.clips.slice(2));
	assert.deepEqual(repaired.changes.filter(change => change.reasonCode === 'media-unavailable').map(change => change.path),
		['sources[0]', 'sources[1]']);
	assertPcmSamplesEqual(await readPcm('intact-first-sequence'), Float32Array.of(-0.5, 0.375, 0, 0));
	assertPcmSamplesEqual(await readPcm('second-sequence'), Float32Array.of(0.25, 0, 0.5, -0.125));
	assertPcmSamplesEqual(await readPcm('managed-peer'), PEER_PCM);
	assert.deepEqual(await store.loadProject(project.id), project);
	assert.deepEqual(store.memory.sources.get('first-sequence'), { ...sequence, sampleBlockChannels: blocks });
});

async function setup(context: TestContext, partialPool = false) {
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await store.close(); });
	const audio = { frameCount: 4, channelCount: 1, sampleRate: SAMPLE_RATE, chunkFrames: 4 };
	for (const [id, pcm] of [['first-pool', FIRST_POOL], ['second-pool', SECOND_POOL], ['managed-peer', PEER_PCM]] as const) {
		const chunkFrames = partialPool && id === 'first-pool' ? 8 : audio.chunkFrames;
		const writer = await store.beginSourceWrite(id, { ...audio, chunkFrames });
		await writer.write([pcm]);
		await writer.commit({ chunkFrames });
	}
	await store.writeSampleBlockSource('first-sequence', 'first-pool', BLOCKS, { ...audio, chunkFrames: 2 });
	await store.writeSampleBlockSource('second-sequence', 'second-pool', BLOCKS, { ...audio, chunkFrames: 2 });
	await store.writeDerivedSource('edited-sequence', 'first-sequence', [{ index: 1, channels: [Float32Array.of(-0.75, 0.25)] }]);
	const ids = ['first-sequence', 'edited-sequence', 'second-sequence', 'managed-peer'];
	if (partialPool) {
		await store.writeSampleBlockSource('intact-first-sequence', 'first-pool', [[{ start: 0, frameCount: 2, poolStartFrame: 1 }]],
			{ ...audio, chunkFrames: 2 });
		ids.push('intact-first-sequence');
	}
	const sources = ids.map(id => createAudioSource({ id, ...audio }));
	const clips = sources.map(source => createAudioClip({ id: `${source.id}-clip`, sourceId: source.id,
		startFrame: 20, durationFrames: source.frameCount, sourceDurationFrames: source.frameCount }));
	const project = createSoundscaperProject({ id: 'recover-shared-audacity-blocks', sources, clips,
		tracks: clips.map(clip => createAudioTrack({ id: `${clip.id}-track`, clipIds: [clip.id] })) });
	await store.saveProject(project);
	return { store, recovery: createSoundscaperProjectRecoveryActions(store), project,
		async readPcm(storageKey: string) {
			const samples: number[] = [];
			for await (const chunk of store.readSourceChunks(storageKey)) {
				assert.ok(chunk.channels[0]);
				samples.push(...chunk.channels[0]);
			}
			return Float32Array.from(samples);
		},
	};
}
