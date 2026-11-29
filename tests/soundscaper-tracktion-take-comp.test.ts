/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioPreviewProject } from '../src/common/editor/engine/audio-preview-project.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { projectTracktionDryClip } from '../src/soundscaper/tracktion-dry-clip-project.ts';
import { readTracktionEditorEdit } from '../src/soundscaper/tracktion-editor-edit.ts';

test('the detached Tracktion timeline keeps placed material and omits only take-only audio', () => {
	const project = createSoundscaperProject({
		sampleRate: 48_000,
		sources: ['take-only', 'placed'].map(id => ({ id, sampleRate: 48_000, frameCount: 12_000, channelCount: 1 })),
		tracks: [{ id: 'track', name: 'Vocal', clipIds: ['placed-clip'] }],
		clips: [{ id: 'placed-clip', sourceId: 'placed', timelineStartFrame: 10_000, durationFrames: 1800 }],
		takeGroups: [{
			id: 'group', sequenceId: 'main-sequence', trackId: 'track', startSample: 100, endSample: 10_000,
			laneOrder: ['lane'], lanes: [{ id: 'lane' }],
			takes: [{ id: 'take', laneId: 'lane', sourceId: 'take-only', startSample: 100, endSample: 10_000, sourceStartSample: 1000 }],
			compRegions: [{ id: 'region', takeId: 'take', startSample: 250, endSample: 9500 }],
		}],
	});
	const authored = structuredClone(project);
	const snapshot = readTracktionEditorEdit(project);
	assert.ok(snapshot);
	assert.deepEqual(snapshot.project.sources.map(({ id }) => id), ['placed']);
	assert.deepEqual(snapshot.project.takeGroups, []);
	assert.deepEqual(snapshot.project.featureRequirements.requirements, []);
	assert.equal(snapshot.project.clips[0]?.timelineStartFrame, 10_000);
	assert.deepEqual(project, authored);
});

for (const channelCount of [1, 6]) test(`Tracktion isolates an unwarped ${channelCount}-channel selection before effects processing`, () => {
	const project = createSoundscaperProject({
		sampleRate: 48_000, masterChannels: Math.max(2, channelCount),
		sources: [{ id: 'source', sampleRate: 48_000, channelCount, frameCount: 12_000 }],
		tracks: [{ id: 'track', clipIds: ['clip'] }],
		clips: [{ id: 'clip', sourceId: 'source', timelineStartFrame: 1000, durationFrames: 6000,
			sourceStartFrame: 2400, sourceDurationFrames: 6000, effectsActive: false }],
	});
	const projected = projectTracktionDryClip(project, {
		trackId: 'track', startFrame: 900, endFrame: 6200, outputFrames: 5300,
		includeMaster: false, includeTrackPan: false, respectMuteSolo: false,
	});
	assert.ok(projected);
	assert.equal(projected.channelCount, channelCount);
	assert.equal(projected.project.masterChannels, Math.max(2, channelCount));
	assert.equal(projected.project.tracks[0]?.type === 'audio' && projected.project.tracks[0].pan, channelCount === 1 ? -1 : 0);
	assert.equal(projected.project.clips[0]?.timelineStartFrame, 1000);
	assert.equal(projected.project.clips[0]?.sourceStartFrame, 2400);
	assert.ok(readTracktionEditorEdit(projected.project));
});

for (const channelCount of [1, 2]) test(`a dry take render preserves ${channelCount} source channels and absolute region clocks`, () => {
	const audition = createAudioPreviewProject({
		sampleRate: 48_000, masterChannels: channelCount,
		sources: [{ id: 'take', sampleRate: 48_000, channelCount, frameCount: 12_000 }],
		tracks: [{ id: 'preview', clipIds: ['region'] }],
		clips: [{ id: 'region', sourceId: 'take', timelineStartFrame: 2345, durationFrames: 5432,
			sourceStartFrame: 345, sourceDurationFrames: 5432, effectsActive: false }],
	});
	const projected = projectTracktionDryClip(audition, {
		trackId: 'preview', startFrame: 2000, endFrame: 7800, outputFrames: 5800,
		includeMaster: false, includeTrackPan: false, respectMuteSolo: false,
	});
	assert.ok(projected);
	assert.equal(projected.channelCount, channelCount);
	assert.equal(projected.project.masterChannels, 2);
	assert.equal(projected.project.tracks[0]?.type === 'audio' && projected.project.tracks[0].pan, channelCount === 1 ? -1 : 0);
	assert.equal(projected.project.clips[0]?.timelineStartFrame, 2345);
	assert.equal(projected.project.clips[0]?.sourceStartFrame, 345);
	assert.equal(projected.project.clips[0]?.durationFrames, 5432);
});
