/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { readClipLoop, withClipLoop } from '../src/common/editor/audio-clip-loop.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const RATE = 48_000;
const PERIOD = 512;
const PHASE = 73;
const LOOP_START = 128;
const DURATION = 1_664;
const ORIGINAL_FADE_OUT = 24;
const GUIDE_START = 2_048;
const GUIDE_FRAMES = 256;

for (const { scenario, offset, end, reversed, enabled, originalFadeOut = ORIGINAL_FADE_OUT } of [
	{ scenario: 'both edges of a reversed loop', offset: 320, end: 1_344, reversed: true, enabled: true },
	{ scenario: 'one whole period from the front', offset: PERIOD, end: DURATION, reversed: false, enabled: true },
	{ scenario: 'both edges with microfades disabled', offset: 320, end: 1_344, reversed: false, enabled: false },
	{ scenario: 'the ending of a forward loop down to its first partial repeat', offset: 0, end: 256, reversed: false, enabled: true },
	{ scenario: 'the ending of a reversed loop down to its first partial repeat', offset: 0, end: 256, reversed: true, enabled: true },
	{ scenario: 'the ending down to one partial repeat with microfades disabled', offset: 0, end: 256, reversed: false, enabled: false },
	{ scenario: 'the beginning down to the final partial repeat', offset: 1_504, end: DURATION, reversed: false, enabled: true, originalFadeOut: 0 },
]) {
	void test(`reopened Trim Outside Selection keeps exact loop phase while cutting ${scenario}`, async context => {
		const fixture = await audioRenderCustody(context);
		const { controller, store } = fixture;
		const source = createAudioSource({ id: 'loop-pcm', sampleRate: RATE, frameCount: PERIOD, channelCount: 1 });
		const guide = createAudioSource({ id: 'guide-pcm', sampleRate: RATE, frameCount: GUIDE_FRAMES, channelCount: 1 });
		const loop = createAudioClip({ id: 'loop', sourceId: source.id, timelineStartFrame: LOOP_START, durationFrames: DURATION,
			sourceDurationFrames: PERIOD, reversed, fadeOutFrames: originalFadeOut,
			opaqueExtensions: withClipLoop({}, { periodFrames: PERIOD, offsetFrames: PHASE }) });
		const guideClip = createAudioClip({ id: 'guide', sourceId: guide.id, timelineStartFrame: GUIDE_START, durationFrames: GUIDE_FRAMES });
		const loopTrack = createAudioTrack({ id: 'repeated-voice', clipIds: [loop.id] });
		const project = createSoundscaperProject({ id: 'loop-selection-microfades', sampleRate: RATE, sources: [source, guide],
			clips: [loop, guideClip], tracks: [loopTrack, createAudioTrack({ id: 'guide-track', clipIds: [guideClip.id] })] });
		const loopPcm = createFixtureSamples(PERIOD, (frame) => frame % 128 < 64 ? 0.25 : 0.1875);
		const guidePcm = createFixtureSamples(GUIDE_FRAMES, (frame) => frame === 0 ? -0 : (frame % 23 - 9) / 64);
		await fixture.open(project, new Map([[source.id, [loopPcm]], [guide.id, [guidePcm]]]));
		await controller.actions.preferences.update({ editing: { applyMicrofadesToNewClips: enabled } });
		const startFrame = LOOP_START + offset, endFrame = LOOP_START + end;
		await controller.actions.timeline.setExactSelection(startFrame, endFrame, { trackIds: [loopTrack.id] });
		const opening = clipboardProject(controller.project);
		const frames = GUIDE_START + GUIDE_FRAMES;
		const before = await fixture.render(frames);
		assert.ok(before[0]![startFrame]! > 0.1);
		if (end < DURATION) assert.ok(before[0]![endFrame - 1]! > 0.1);

		await controller.actions.edit.trimOutsideSelection();
		const result = clipboardProject(controller.project);
		const retained = result.clips.find(clip => clip.id === loop.id);
		assert.ok(retained?.kind === 'audio');
		const duration = endFrame - startFrame;
		const phase = (PHASE + offset) % PERIOD;
		const repeats = phase + duration > PERIOD;
		const sourceStart = repeats ? 0 : reversed ? PERIOD - phase - duration : phase;
		assert.deepEqual([retained.timelineStartFrame, retained.durationFrames, retained.sourceStartFrame, retained.sourceDurationFrames],
			[startFrame, duration, sourceStart, repeats ? PERIOD : duration]);
		assert.deepEqual(readClipLoop(retained), repeats ? { periodFrames: PERIOD, offsetFrames: phase } : null);
		assert.equal(retained.reversed, reversed);
		const after = await fixture.render(frames);
		assert.equal(after[0]![startFrame - 1], 0);
		const automaticFade = enabled ? Math.min(96, Math.floor(duration / 2)) : 0;
		const fadeIn = offset > 0 ? automaticFade : 0;
		const fadeOut = end < DURATION ? automaticFade : originalFadeOut;
		assertPcmChannelsEqual(after.map(channel => channel.subarray(startFrame + fadeIn, endFrame - fadeOut)),
			before.map(channel => channel.subarray(startFrame + fadeIn, endFrame - fadeOut)), 'exact retained loop interior');
		assertPcmChannelsEqual(after.map(channel => channel.subarray(GUIDE_START)),
			before.map(channel => channel.subarray(GUIDE_START)), 'independent guide rendering');
		assertPcmChannelsEqual(await readCustodyPcm(store, source), [loopPcm], 'original loop source PCM');
		assertPcmChannelsEqual(await readCustodyPcm(store, guide), [guidePcm], 'signed-zero guide source PCM');
		if (fadeIn > 0) assert.ok(Math.abs(after[0]![startFrame]!) < 0.004, `the new start tapers, got ${String(after[0]![startFrame])}`);
		else assert.equal(after[0]![startFrame], before[0]![startFrame]);
		if (enabled && end < DURATION) assert.ok(Math.abs(after[0]![endFrame - 1]!) < 0.004,
			`the new ending tapers, got ${String(after[0]![endFrame - 1])}`);
		if (end === DURATION && originalFadeOut > 0) assertPcmChannelsEqual(after.map(channel => channel.subarray(endFrame - originalFadeOut, endFrame)),
			before.map(channel => channel.subarray(endFrame - originalFadeOut, endFrame)), 'exact authored fade at unchanged end');
		assert.deepEqual([retained.fadeInFrames, retained.fadeOutFrames], [fadeIn, fadeOut]);
		await controller.actions.edit.undo();
		assert.deepEqual(clipboardProject(controller.project).clips, opening.clips);
		await controller.actions.edit.redo();
		assert.deepEqual(clipboardProject(controller.project).clips, result.clips);
	});
}
