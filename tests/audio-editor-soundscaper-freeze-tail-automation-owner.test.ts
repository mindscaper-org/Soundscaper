/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { planFreezeRange } from '../src/soundscaper/editor-audio-track-freeze-render.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

void test('Freeze tail honors a filter lane only on the filter owner', () => {
	const clipFrames = 48;
	const source = createAudioSource({ id: 'editorial-source', frameCount: clipFrames, sampleRate: 48_000, channelCount: 1 });
	const effect = { id: 'shared-local-filter-id', type: 'highpass', enabled: true, params: { frequency: 1_000, q: 1 } };
	const voice = createAudioClip({ id: 'voice-line', sourceId: source.id, durationFrames: clipFrames });
	const guide = createAudioClip({ id: 'guide-line', sourceId: source.id, durationFrames: clipFrames });
	const tracks = [createAudioTrack({ id: 'voice', clipIds: [voice.id], effects: [effect] }),
		createAudioTrack({ id: 'guide', clipIds: [guide.id], effects: [effect] })];
	const project = createSoundscaperProject({ id: 'freeze-tail-automation-owner',
		sampleRate: 48_000, tracks, clips: [voice, guide], sources: [source] });
	const automate = (trackId: string) => createSoundscaperProject({ ...project, automationLanes: [{
		id: 'filter-frequency', timebase: 'absolute-samples',
		address: { kind: 'effect', strip: { kind: 'track', id: trackId }, effectId: effect.id, parameterId: 'frequency' },
		points: [{ id: 'slow-contour', position: 0, value: 10 }], segments: [],
	}] });
	const staticVoice = planFreezeRange(project, 'voice');
	const automatedVoice = planFreezeRange(automate('voice'), 'voice');
	assert.deepEqual(staticVoice, { renderStartFrame: 0, renderFrameCount: 364 });
	assert.deepEqual(automatedVoice, { renderStartFrame: 0, renderFrameCount: 46_015 });
	assert.ok(planFreezeRange(automate('guide'), 'guide').renderFrameCount > planFreezeRange(project, 'guide').renderFrameCount);
	assert.deepEqual(planFreezeRange(automate('guide'), 'voice'), staticVoice);

	const clipRack = createAudioClip({ ...voice, effects: [effect] });
	const clipAndTrack = createSoundscaperProject({ ...automate('voice'), clips: [clipRack, guide] });
	assert.deepEqual(planFreezeRange(clipAndTrack, 'voice'), {
		renderStartFrame: 0, renderFrameCount: automatedVoice.renderFrameCount + staticVoice.renderFrameCount - clipFrames,
	});
});
