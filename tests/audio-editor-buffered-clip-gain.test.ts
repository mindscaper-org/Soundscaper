/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareBufferedClip } from '../src/common/editor/engine/clip-scheduler-buffered-source.ts';
import type { ClipSchedulePlan } from '../src/common/editor/engine/clip-schedule-plan.ts';
import type { AudioScheduledSourceNode } from '../src/common/editor/engine/project-graph.ts';
import { MockAudioBuffer, MockAudioContext } from './helpers/mock-audio-context.js';

function prepare(clip: ClipSchedulePlan['clip'], options: Partial<ClipSchedulePlan> = {}) {
	const audio = new MockAudioContext();
	const track = audio.createGain();
	const sources = new Set<AudioScheduledSourceNode>();
	const plan: ClipSchedulePlan = {
		clip, trackInput: track as unknown as AudioNode,
		originalBuffer: new MockAudioBuffer(2, 48_000, 48_000) as unknown as AudioBuffer,
		chunkSource: null, reversed: false, offsetFrame: 0, sourceSampleRate: 48_000,
		playbackRate: 1, segmentDuration: 1, segmentStart: 0, segmentEnd: 48_000,
		relativeStart: 0, duration: 48_000, crossfadeInRanges: [], crossfadeOutRanges: [],
		...options,
	};
	const prepared = prepareBufferedClip({
		plan, context: audio as unknown as BaseAudioContext, fromFrame: 0, sampleRate: 48_000, transportRate: 1,
		reversedBuffers: new WeakMap(), activeSources: sources, allNodes: [], mode: 'live',
	});
	const source = audio.bufferSources[0]!;
	return { audio, track, source, sources, prepared };
}

test('a unity-gain resident clip connects directly to its input and releases on completion', () => {
	const { audio, track, source, sources, prepared } = prepare({ gain: 1, envelope: [], fadeInFrames: 0, fadeOutFrames: 0 });
	assert.deepEqual(audio.nodeKinds, ['gain', 'buffer-source']);
	assert.ok(source.connections[0] === track);
	prepared.prepareStart(2);
	prepared.start(null);
	assert.deepEqual(source.started, [2, 0, 1]);
	assert.equal(sources.size, 1);
	source.onended();
	assert.equal(sources.size, 0);
	assert.equal(source.disconnected, true);
});

for (const [label, clip, options] of [
	['clip gain', { gain: .5 }, {}],
	['inversion', { inverted: true }, {}],
	['envelope', { envelope: [{ frame: 0, value: .5 }] }, {}],
	['fade in', { fadeInFrames: 100 }, {}],
	['fade out', { fadeOutFrames: 100 }, {}],
	['crossfade', {}, { crossfadeOutRanges: [[47_900, 48_000]] as const }],
] satisfies readonly [string, ClipSchedulePlan['clip'], Partial<ClipSchedulePlan>][]) {
	test(`a resident clip with ${label} retains its gain processing`, () => {
		const { track, source, prepared } = prepare(clip, options);
		assert.ok(source.connections[0] !== track);
		prepared.prepareStart(2);
		prepared.start(null);
		assert.deepEqual(source.started, [2, 0, 1]);
	});
}
