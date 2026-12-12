/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { repairSoundscaperProject } from '../src/soundscaper/editor-project-recovery-repair.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

void test('repair admits intact tracks in both sequences without cloning progressively larger drafts', context => {
	const tracks = Array.from({ length: 24 }, (_, index) => createAudioTrack({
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
	const tracks = Array.from({ length: 3 }, (_, index) => createAudioTrack({
		id: `track-${String(index)}`, name: `Recorded track ${String(index)}`, gain: 0.5, pan: 0.25, clipIds: [],
	}));
	const original = createSoundscaperProject({ id: 'isolated-recovery-track', tracks });
	const damaged = { ...original, tracks: original.tracks.map((track, index) => index === 1 ? { ...track, gain: -1 } : track) };
	const repaired = repairSoundscaperProject(damaged, new Set());
	assert.deepEqual(repaired.project.tracks, original.tracks.map((track, index) => index === 1 ? { ...track, gain: 1 } : track));
	assert.deepEqual(repaired.project.sequences, original.sequences);
	assert.ok(repaired.changes.some(change => change.path === 'tracks[1].gain'));
});
