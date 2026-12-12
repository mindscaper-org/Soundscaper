/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { planFreezeRange } from '../src/soundscaper/editor-audio-track-freeze-render.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

void test('Freeze planning skips clip racks whose maximum tail ends before the last clip', () => {
	const source = createAudioSource({ id: 'switch-cue-source', frameCount: 64, sampleRate: 48_000, channelCount: 1 });
	const expired = Array.from({ length: 128 }, (_, index) => createAudioClip({
		id: 'previous-cue-' + String(index), sourceId: source.id, durationFrames: 64, timelineStartFrame: 128 * index,
		effects: [{ id: 'expired-clip-delay-' + String(index), type: 'delay', enabled: true,
			params: { time: 0.9, feedback: 0.9, mix: 0.5 } }],
	}));
	const last = createAudioClip({ id: 'last-cue', sourceId: source.id, durationFrames: 64, timelineStartFrame: 960_000,
		effects: [{ id: 'ending-delay', type: 'delay', enabled: true, params: { time: 0.01, feedback: 0, mix: 0.5 } }] });
	const nearEnd = createAudioClip({ id: 'long-trailing-cue', sourceId: source.id, durationFrames: 64, timelineStartFrame: 482_000,
		effects: [{ id: 'still-ringing-delay', type: 'delay', enabled: true, params: { time: 0.9, feedback: 0.9, mix: 0.5 } }] });
	const clips = [...expired, nearEnd, last];
	const track = createAudioTrack({ id: 'show-cues', clipIds: clips.map(clip => clip.id) });
	const project = createSoundscaperProject({ id: 'freeze-expired-tail-fixture',
		sampleRate: 48_000, sources: [source], clips, tracks: [track] });
	const originalReduce = Array.prototype.reduce;
	let expiredRackReads = 0;
	Array.prototype.reduce = new Proxy(originalReduce, {
		apply(target, receiver, args) {
			if (Array.isArray(receiver) && receiver.length === 1 && String(receiver[0]?.id).startsWith('expired-clip-delay-')
				&& new Error().stack?.includes('at rackTailFrames')) expiredRackReads += 1;
			return Reflect.apply(target, receiver, args);
		},
	});
	let range: ReturnType<typeof planFreezeRange>;
	try { range = planFreezeRange(project, track.id); }
	finally { Array.prototype.reduce = originalReduce; }
	assert.deepEqual(range, { renderStartFrame: 0, renderFrameCount: 962_064 });
	assert.equal(expiredRackReads, 0);
});
