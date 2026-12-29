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

const SAMPLE_RATE = 48_000;
const PERIOD = 512;
const PHASE = 73;
const START = 128;
const LENGTH = 1_664;
const GUIDE_START = 2_048;
const GUIDE_FRAMES = 64;

for (const { reversed, cut, enabled } of [
	{ reversed: false, cut: 40, enabled: true },
	{ reversed: true, cut: 40, enabled: true },
	{ reversed: false, cut: 130, enabled: true },
	{ reversed: false, cut: 40, enabled: false },
] as const) {
	void test(`loop period trim keeps the audible opening (reverse ${String(reversed)}, cut ${String(cut)}, automatic fades ${String(enabled)})`, async context => {
		const { controller, open, render, store } = await audioRenderCustody(context);
		const loop = createAudioSource({ id: 'authored-period', sampleRate: SAMPLE_RATE, frameCount: PERIOD, channelCount: 1 });
		const guide = createAudioSource({ id: 'separate-guide', sampleRate: SAMPLE_RATE, frameCount: GUIDE_FRAMES, channelCount: 1 });
		const clip = createAudioClip({ id: 'retained-loop', sourceId: loop.id, timelineStartFrame: START, durationFrames: LENGTH,
			sourceDurationFrames: PERIOD, reversed, fadeOutFrames: 19, fadeOutShape: 2,
			opaqueExtensions: withClipLoop({}, { periodFrames: PERIOD, offsetFrames: PHASE }) });
		const guideClip = createAudioClip({ id: 'guide-clip', sourceId: guide.id, timelineStartFrame: GUIDE_START, durationFrames: GUIDE_FRAMES });
		const track = createAudioTrack({ id: 'loop-track', clipIds: [clip.id] });
		const guideTrack = createAudioTrack({ id: 'guide-track', clipIds: [guideClip.id] });
		const project = createSoundscaperProject({ id: 'authored-loop-period', sampleRate: SAMPLE_RATE,
			sources: [loop, guide], clips: [clip, guideClip], tracks: [track, guideTrack] });
		const programme = createFixtureSamples(PERIOD, (frame) => frame === 5 ? -0 : (32 + frame % 23) / 128);
		const reference = createFixtureSamples(GUIDE_FRAMES, (frame) => frame === 5 ? -0 : (frame % 23 - 9) / 64);
		await open(project, new Map([[loop.id, [programme]], [guide.id, [reference]]]));
		await controller.actions.preferences.update({ editing: { applyMicrofadesToNewClips: enabled } });
		const original = clipboardProject(controller.project);
		const frames = GUIDE_START + GUIDE_FRAMES;
		const before = await render(frames);
		assert.ok(before[0]![START]! > 0.1);
		await controller.actions.clip.trim(clip.id, { timelineStartFrame: START + cut, durationFrames: LENGTH - cut });
		const edited = clipboardProject(controller.project);
		const retained = edited.clips.find(({ id }) => id === clip.id);
		assert.ok(retained?.kind === 'audio');
		const retainsOpening = cut <= PHASE;
		assert.deepEqual(readClipLoop(retained), { periodFrames: PERIOD - cut, offsetFrames: retainsOpening ? PHASE - cut : 0 });
		assert.deepEqual([retained.timelineStartFrame, retained.durationFrames, retained.sourceStartFrame, retained.sourceDurationFrames],
			[START, LENGTH, reversed ? 0 : cut, PERIOD - cut]);
		assert.deepEqual([retained.fadeOutFrames, retained.fadeOutShape], [19, 2]);
		const played = await render(frames);
		if (retainsOpening) assertPcmChannelsEqual(played.map(channel => channel.subarray(START, START + 128)),
			before.map(channel => channel.subarray(START, START + 128)), 'the unchanged opening of the trimmed repeat');
		else assert.ok(Math.abs(played[0]![START]!) < 0.004, 'the newly exposed opening fades in');
		assert.equal(retained.fadeInFrames, enabled && !retainsOpening ? 96 : 0);
		assertPcmChannelsEqual(played.map(channel => channel.subarray(GUIDE_START)), before.map(channel => channel.subarray(GUIDE_START)), 'unchanged guide');
		assertPcmChannelsEqual(await readCustodyPcm(store, loop), [programme], 'original signed-zero loop PCM');
		assertPcmChannelsEqual(await readCustodyPcm(store, guide), [reference], 'original signed-zero guide PCM');
		await controller.actions.edit.undo();
		assert.deepEqual(clipboardProject(controller.project).clips, original.clips);
		assertPcmChannelsEqual(await render(frames), before, 'Undo PCM');
		await controller.actions.edit.redo();
		assert.deepEqual(clipboardProject(controller.project).clips, edited.clips);
		assertPcmChannelsEqual(await render(frames), played, 'Redo PCM');
	});
}

for (const { reversed, phase, duration, retainsClosing } of [
	{ reversed: false, phase: 150, duration: 1_536, retainsClosing: true },
	{ reversed: true, phase: 150, duration: 1_536, retainsClosing: true },
	{ reversed: false, phase: 60, duration: 1_536, retainsClosing: false },
	{ reversed: false, phase: 150, duration: 1_300, retainsClosing: false },
] as const) {
	void test(`loop period closing trim retains only an exact fade window (reverse ${String(reversed)}, phase ${String(phase)}, length ${String(duration)})`, async context => {
		const { controller, open, render, store } = await audioRenderCustody(context);
		const source = createAudioSource({ id: 'loop-source', frameCount: PERIOD, sampleRate: SAMPLE_RATE, channelCount: 1 });
		const clip = createAudioClip({ id: 'loop', sourceId: source.id, timelineStartFrame: START, durationFrames: duration,
			sourceDurationFrames: PERIOD, reversed, fadeInFrames: 19, fadeInShape: 2,
			opaqueExtensions: withClipLoop({}, { periodFrames: PERIOD, offsetFrames: phase }) });
		const project = createSoundscaperProject({ id: 'closing-period-trim', sampleRate: SAMPLE_RATE, sources: [source], clips: [clip],
			tracks: [createAudioTrack({ id: 'loop-track', clipIds: [clip.id] })] });
		const samples = [createFixtureSamples(PERIOD, (frame) => frame === 5 ? -0 : (32 + frame % 23) / 128)];
		await open(project, new Map([[source.id, samples]]));
		await controller.actions.preferences.update({ editing: { applyMicrofadesToNewClips: true } });
		const opening = clipboardProject(controller.project);
		const end = START + duration;
		const original = await render(end);
		assert.ok(original[0]![end - 1]! > 0.1);
		const cut = 128;
		await controller.actions.clip.trim(clip.id, { durationFrames: duration - cut });
		const edited = clipboardProject(controller.project);
		const retained = edited.clips[0];
		assert.ok(retained?.kind === 'audio');
		assert.deepEqual(readClipLoop(retained), { periodFrames: PERIOD - cut, offsetFrames: phase });
		assert.deepEqual([retained.timelineStartFrame, retained.durationFrames, retained.sourceStartFrame, retained.sourceDurationFrames],
			[START, duration, reversed ? cut : 0, PERIOD - cut]);
		assert.deepEqual([retained.fadeInFrames, retained.fadeInShape], [19, 2]);
		const after = await render(end);
		assert.notDeepEqual(after.map(channel => channel.subarray(START + 380, START + 512)),
			original.map(channel => channel.subarray(START + 380, START + 512)), 'the repeat period really changed');
		if (retainsClosing) {
			assertPcmChannelsEqual(after.map(channel => channel.subarray(end - 96)),
				original.map(channel => channel.subarray(end - 96)), 'unchanged closing sample window');
		} else assert.ok(Math.abs(after[0]![end - 1]!) < 0.005, 'newly exposed closing samples still fade');
		assert.equal(retained.fadeOutFrames, retainsClosing ? 0 : 96);
		assertPcmChannelsEqual(await readCustodyPcm(store, source), samples, 'original signed-zero source');
		await controller.actions.edit.undo();
		assert.deepEqual(clipboardProject(controller.project).clips, opening.clips);
		assertPcmChannelsEqual(await render(end), original, 'Undo PCM');
		await controller.actions.edit.redo();
		assert.deepEqual(clipboardProject(controller.project).clips, edited.clips);
		assertPcmChannelsEqual(await render(end), after, 'Redo PCM');
	});
}
