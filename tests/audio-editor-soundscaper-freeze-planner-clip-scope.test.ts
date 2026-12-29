/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { planFreezeRange } from '../src/soundscaper/editor-audio-track-freeze-render.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

void test('the Track Freeze range planner indexes only clips owned by the selected track', context => {
	const source = createAudioSource({ id: 'recording', sampleRate: 48_000, frameCount: 48, channelCount: 1 });
	const guides = createFixtureArray(128, (index) => createAudioClip({
		id: `guide-${index}`, sourceId: source.id, timelineStartFrame: index * 64, durationFrames: 32,
	}));
	const voice = [512, 576].map((timelineStartFrame, index) => createAudioClip({
		id: `voice-${index}`, sourceId: source.id, timelineStartFrame, durationFrames: 24,
	}));
	const project = createSoundscaperProject({ id: 'freeze-selected-clips', sampleRate: 48_000, sources: [source],
		clips: [...guides, ...voice], tracks: [createAudioTrack({ id: 'guide', clipIds: guides.map(({ id }) => id) }),
			createAudioTrack({ id: 'voice', clipIds: voice.map(({ id }) => id).reverse() })],
	});
	const set = Map.prototype.set;
	const min = Math.min;
	let guideInsertions = 0;
	let spreadFrameCoordinates = 0;
	const measured = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
		if (typeof key === 'string' && key.startsWith('guide-')) {
			const stack = new Error().stack?.split('\n') ?? [];
			const index = stack.findIndex(frame => frame.includes('at exactRecordIdIndex'));
			if (index >= 0 && stack[index + 1]?.includes('at planFreezeRange')) ++guideInsertions;
		}
		return set.call(this, key, value);
	});
	const observedRange = context.mock.method(Math, 'min', (...values: number[]) => {
		if (values.length > 2 && new Error().stack?.includes('at planFreezeRange')) spreadFrameCoordinates += values.length;
		return min(...values);
	});
	try {
		assert.deepEqual(planFreezeRange(project, 'voice'), { renderStartFrame: 512, renderFrameCount: 88 });
		assert.equal(guideInsertions, 0);
		assert.deepEqual(planFreezeRange(project, 'guide'), { renderStartFrame: 0, renderFrameCount: 127 * 64 + 32 });
	} finally { measured.mock.restore(); observedRange.mock.restore(); }
	assert.equal(spreadFrameCoordinates, 0);
});
