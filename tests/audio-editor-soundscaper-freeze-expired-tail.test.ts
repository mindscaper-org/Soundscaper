/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { planFreezeRange } from '../src/soundscaper/editor-audio-track-freeze-render.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

void test('Freeze planning skips clip racks whose maximum tail ends before the last clip', () => {
	const source = createAudioSource({ id: 'switch-cue-source', frameCount: 64, sampleRate: 48_000, channelCount: 1 });
	const expired = createFixtureArray(128, (index) => createAudioClip({
		id: `previous-cue-${String(index)}`, sourceId: source.id, durationFrames: 64, timelineStartFrame: 128 * index,
		effects: [{ id: `expired-clip-delay-${String(index)}`, type: 'delay', enabled: true,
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

void test('Freeze planning skips empty insert racks without shortening the authored effect tail', () => {
	const source = createAudioSource({ id: 'plain-source', frameCount: 48, sampleRate: 48_000, channelCount: 1 });
	const plain = createFixtureArray(128, (index) => createAudioClip({
		id: `plain-clip-${index}`, sourceId: source.id, timelineStartFrame: 12 + index * 64, durationFrames: 48,
	}));
	const ending = createAudioClip({ id: 'ending-cue', sourceId: source.id, timelineStartFrame: 12 + 128 * 64, durationFrames: 48,
		effects: [{ id: 'ending-delay', type: 'delay', enabled: true, params: { time: 0.01, feedback: 0, mix: 0.5 } }],
	});
	const clips = [...plain, ending];
	const track = createAudioTrack({ id: 'edited-take', clipIds: clips.map(clip => clip.id) });
	const project = createSoundscaperProject({ id: 'freeze-empty-racks', sources: [source], clips, tracks: [track] });
	const reduce = Array.prototype.reduce;
	let emptyTailReads = 0;
	Array.prototype.reduce = new Proxy(reduce, { apply(target, receiver: unknown, args) {
		if (Array.isArray(receiver) && receiver.length === 0 && new Error().stack?.includes('at rackTailFrames')) emptyTailReads += 1;
		return Reflect.apply(target, receiver, args) as unknown;
	} });
	let range: ReturnType<typeof planFreezeRange>;
	try { range = planFreezeRange(project, track.id); }
	finally { Array.prototype.reduce = reduce; }
	assert.deepEqual(range, { renderStartFrame: 12, renderFrameCount: 128 * 64 + 48 + 480 });
	assert.equal(emptyTailReads, 0);
});
