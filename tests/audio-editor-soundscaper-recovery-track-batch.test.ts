/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { repairSoundscaperProject } from '../src/soundscaper/editor-project-recovery-repair.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody, independentlyHashPcm } from './helpers/audio-render-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

void test('repair admits intact tracks in both sequences without cloning progressively larger drafts', context => {
	const tracks = createFixtureArray(24, (index) => createAudioTrack({
		id: `track-${String(index)}`, name: `Recorded track ${String(index)}`, gain: 0.5 + index / 48, clipIds: [],
	}));
	const original = createSoundscaperProject({ id: 'bulk-recovery-tracks', tracks, primarySequenceId: 'intro', sequences: [
		{ id: 'intro', rate: { num: 24, den: 1 }, trackIds: tracks.slice(0, 12).map(track => track.id) },
		{ id: 'program', rate: { num: 30, den: 1 }, trackIds: tracks.slice(12).map(track => track.id) },
	] });
	const damaged = { ...original, metadata: { damaged: true } };
	const clone = globalThis.structuredClone;
	const observedTrackCounts: number[] = [];
	const observation = context.mock.method(globalThis, 'structuredClone', <Value>(value: Value, options?: StructuredSerializeOptions): Value => {
		if (value && typeof value === 'object' && 'id' in value && value.id === original.id
			&& 'tracks' in value && Array.isArray(value.tracks)) observedTrackCounts.push(value.tracks.length);
		return clone(value, options);
	});
	try {
		const repaired = repairSoundscaperProject(damaged, new Set());
		assert.deepEqual(repaired.project.tracks, original.tracks);
		assert.deepEqual(repaired.project.sequences, original.sequences);
		assert.deepEqual(repaired.project.mixer, original.mixer);
		assert.ok(repaired.changes.some(change => change.path === 'metadata'));
		assert.ok(observedTrackCounts.includes(0));
		assert.ok(observedTrackCounts.includes(tracks.length));
		assert.deepEqual(observedTrackCounts.filter(count => count > 0 && count < tracks.length), []);
	} finally { observation.mock.restore(); }
});

void test('repair individually restores surviving controls and track identity when the batch contains one invalid track', () => {
	const tracks = createFixtureArray(3, (index) => createAudioTrack({
		id: `track-${String(index)}`, name: `Recorded track ${String(index)}`, gain: 0.5, pan: 0.25, clipIds: [],
	}));
	const original = createSoundscaperProject({ id: 'isolated-recovery-track', tracks });
	const damaged = { ...original, tracks: original.tracks.map((track, index) => index === 1 ? { ...track, gain: -1 } : track) };
	const repaired = repairSoundscaperProject(damaged, new Set());
	assert.deepEqual(repaired.project.tracks, original.tracks.map((track, index) => index === 1 ? { ...track, gain: 1 } : track));
	assert.deepEqual(repaired.project.sequences, original.sequences);
	assert.ok(repaired.changes.some(change => change.path === 'tracks[1].gain'));
});

for (const damage of ['unrelated-metadata', 'invalid-height', 'duplicate-id'] as const) {
	void test(`Recover Copy batches the intact tracks of a reopened two-sequence project after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); });
		const { archive, store, controller, render } = await audioRenderCustody(context);
		const sampleRate = 48_000;
		const dialogue = createFixtureSamples(64, (position) => position === 0 ? -0 : 0.5);
		const music = createFixtureSamples(64, (position) => position === 0 ? -0 : -0.25);
		const authoredSamples = [dialogue, music];
		const sources = authoredSamples.map((pcm, index) => createAudioSource({ id: `recording-${String(index)}`,
			frameCount: pcm.length, sampleRate, channelCount: 1, contentSha256: independentlyHashPcm([pcm]) }));
		for (const [index, source] of sources.entries()) {
			const writer = await sender.beginSourceWrite(source.storageKey, source);
			await writer.write([authoredSamples[index]!]);
			await writer.commit();
		}
		const clips = sources.map(({ id }, index) => createAudioClip({ id: `item-${String(index)}`, sourceId: id,
			durationFrames: 64, timelineStartFrame: 8 + index * 96 }));
		const tracks = createFixtureArray(48, (index) => createAudioTrack({ id: `strip-${String(index)}`,
			name: `Recorded track ${String(index)}`, height: 128, gain: 0.5 + index / 48, locked: index === 0,
			clipIds: clips[index] ? [clips[index]!.id] : [] }));
		const saved = createSoundscaperProject({ id: 'recover-mixed-track-runs', sampleRate, sources, tracks, clips,
			primarySequenceId: 'programme', sequences: [
				{ id: 'programme', rate: { num: 25, den: 1 }, trackIds: tracks.slice(0, 24).map(track => track.id) },
				{ id: 'alternate', rate: { num: 30, den: 1 }, trackIds: tracks.slice(24).map(track => track.id) },
			], selection: { startFrame: 8, endFrame: 72, trackIds: [tracks[0]!.id], clipIds: [clips[0]!.id] } });
		const exported = await archive.exportScapeProject(saved, sender);
		assert.ok(exported.blob);
		const damagedIndex = 23;
		const damagedId = tracks[damagedIndex]!.id;
		const originalOwner = tracks[7]!.id;
		const damaged = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { tracks: Record<string, unknown>[]; metadata: Record<string, unknown> };
			if (damage === 'invalid-height') raw.tracks[damagedIndex]!.height = 8;
			else if (damage === 'duplicate-id') raw.tracks[damagedIndex]!.id = originalOwner;
			else raw.metadata.year = 2026;
		});
		const clone = globalThis.structuredClone;
		const observedTrackCounts: number[] = [];
		const observation = context.mock.method(globalThis, 'structuredClone', <Value>(value: Value, options?: StructuredSerializeOptions): Value => {
			if (value && typeof value === 'object' && 'id' in value && value.id === saved.id
				&& 'tracks' in value && Array.isArray(value.tracks) && 'clips' in value && Array.isArray(value.clips)
				&& value.clips.length === 0) observedTrackCounts.push(value.tracks.length);
			return clone(value, options);
		});
		const result = await archive.importScapeProject(damaged, store, { recover: true }).finally(() => { observation.mock.restore(); });
		const reopened: unknown = await store.loadProject(result.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, saved.id);
		const expectedTracks = damage === 'duplicate-id' ? saved.tracks.filter(({ id }) => id !== damagedId)
			: saved.tracks.map((track, index) => damage === 'invalid-height' && index === damagedIndex
				? { ...track, height: createAudioTrack().height } : track);
		assert.deepEqual(reopened.tracks, expectedTracks);
		assert.deepEqual(reopened.sequences, damage === 'duplicate-id' ? saved.sequences.map(sequence => ({ ...sequence,
			trackIds: sequence.trackIds.filter(id => id !== damagedId), trackNodes: sequence.trackNodes.filter(({ id }) => id !== damagedId),
		})) : saved.sequences);
		assert.deepEqual(reopened.clips, saved.clips);
		assert.deepEqual(reopened.selection, saved.selection);
		for (const [index, source] of sources.entries()) {
			assertPcmChannelsEqual(await readCustodyPcm(store, source), [authoredSamples[index]!], source.id);
		}
		const changes = (result.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(({ path }) => path.startsWith('tracks[')) ?? [];
		const slot = `tracks[${String(damagedIndex)}]`;
		assert.deepEqual(changes.map(({ path, reasonCode }) => [path, reasonCode]), damage === 'unrelated-metadata' ? []
			: [[slot, 'data-reset'], [damage === 'invalid-height' ? `${slot}.height` : slot, 'data-reset']]);
		assert.ok(changes.every(({ reason }) => (damage === 'invalid-height' ? /height/u : /duplicate/iu).test(reason)));
		await controller.actions.project.open(reopened);
		const actual = await render(192);
		for (const channel of actual) {
			assert.ok(channel[32]! > 0.1);
			assert.ok(channel[128]! < -0.05);
		}
		await controller.actions.project.open(saved);
		assertPcmChannelsEqual(actual, await render(192), 'the recovered tracks render the original mix');
		const partialDrafts = observedTrackCounts.filter(count => count > 0 && count < expectedTracks.length);
		const maximumDrafts = damage === 'unrelated-metadata' ? 0 : damage === 'invalid-height' ? 36 : 20;
		assert.ok(partialDrafts.length <= maximumDrafts, `cloned ${String(partialDrafts.length)} partially restored track drafts`);
	});
}
