/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createVideoClip, createVideoSource, createVideoTrack } from '../src/common/editor/project-media-factory.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { createSoundscaperProjectRecoveryCopy, inspectSoundscaperProjectRecovery } from '../src/soundscaper/editor-project-recovery-service.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';

for (const sequenceId of ['intro', 'programme']) {
	void test(`recovery uses the intact ${sequenceId} hierarchy to preserve video after losing the track list`, async context => {
		const { store, original } = await fixture(context);
		const damaged = { ...original, sequences: original.sequences.map(sequence => (
			sequence.id === sequenceId ? { ...sequence, trackIds: [] } : sequence
		)) };
		const recovered = await recover(store, damaged);
		assert.deepEqual(recovered.project.clips, original.clips);
		assert.deepEqual(recovered.project.sources, original.sources);
		assert.deepEqual(recovered.project.tracks, original.tracks);
		assert.deepEqual(recovered.project.sequences, original.sequences);
	});
}

for (const hasTrackList of [false, true]) {
	void test(`recovery uses only an independent track list when saved hierarchies conflict, list=${String(hasTrackList)}`, async context => {
		const { store, original } = await fixture(context);
		const [intro, programme] = original.sequences;
		assert.ok(intro && programme);
		const conflictingNode = programme.trackNodes[0];
		assert.ok(conflictingNode);
		const damaged = { ...original, sequences: [
			{ ...intro, trackNodes: [...intro.trackNodes, conflictingNode] },
			{ ...programme, trackIds: hasTrackList ? programme.trackIds : [] },
		] };
		const recovered = await recover(store, damaged);
		assert.deepEqual(recovered.project.clips, hasTrackList ? original.clips : original.clips.slice(0, 1));
		assert.deepEqual(recovered.project.sources, hasTrackList ? original.sources : original.sources.slice(0, 1));
	});
}

async function fixture(context: TestContext) {
	const rate = { num: 30, den: 1 };
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await store.close(); });
	const entries = await Promise.all(['intro', 'programme'].map(async sequenceId => {
		const bytes = new TextEncoder().encode(`camera video for ${sequenceId}`);
		const source = createVideoSource({
			id: `${sequenceId}-camera`, mimeType: 'video/mp4', width: 16, height: 16, sampleFrameCount: 1_600,
			sourceFrameCount: 1, frameRate: rate, contentSha256: digestBytes(bytes),
		});
		const clip = createVideoClip({
			id: `${sequenceId}-clip`, sourceId: source.id, sequenceId, sequenceStartFrame: 0,
			sequenceFrameCount: 1, sourceInFrame: 0, sourceFrameCount: 1,
		}, { projectSampleRate: 48_000, sequence: { id: sequenceId, rate }, source });
		const track = createVideoTrack({ id: `${sequenceId}-picture`, clipIds: [clip.id] });
		await store.writeMediaAsset(source.storageKey, new Blob([bytes], { type: 'video/mp4' }));
		return { source, clip, track, sequence: { id: sequenceId, rate, trackIds: [track.id] } };
	}));
	const original = createSoundscaperProject({
		id: 'sequence-projection', primarySequenceId: 'intro',
		sources: entries.map(({ source }) => source), clips: entries.map(({ clip }) => clip),
		tracks: entries.map(({ track }) => track), sequences: entries.map(({ sequence }) => sequence),
	});
	await store.saveProject(original);
	return { store, original };
}

async function recover(store: ReturnType<typeof createSoundscaperEphemeralProjectStore>, damaged: unknown) {
	const projectId = 'sequence-projection';
	store.memory.projects.set(projectId, damaged);
	const inspection = await inspectSoundscaperProjectRecovery(store, projectId);
	assert.equal(inspection.candidates[0]?.status, 'repairable');
	const result = await createSoundscaperProjectRecoveryCopy(store, inspection, 0);
	assert.ok(validateSoundscaperProject(result.project));
	assert.notEqual(result.project.id, projectId);
	assert.deepEqual(await store.loadProject(result.project.id), result.project);
	assert.deepEqual(store.memory.projects.get(projectId), damaged);
	return result;
}
