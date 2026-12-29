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
const DURATION = 1_664;
const CUT = 768;
const GUIDE_START = 2_048;
const GUIDE_FRAMES = 256;

for (const [microfades, reversed] of [[true, false], [true, true], [false, false]] as const) {
	void test(`splitting a reopened ${reversed ? 'reversed' : 'forward'} audio loop with microfades ${microfades ? 'enabled' : 'disabled'}`, async context => {
		const fixture = await audioRenderCustody(context);
		const { controller, store } = fixture;
		const source = createAudioSource({ id: 'loop-pcm', sampleRate: RATE, frameCount: PERIOD, channelCount: 1 });
		const guide = createAudioSource({ id: 'guide-pcm', sampleRate: RATE, frameCount: GUIDE_FRAMES, channelCount: 1 });
		const loop = createAudioClip({ id: 'loop', sourceId: source.id, durationFrames: DURATION, sourceDurationFrames: PERIOD, reversed,
			opaqueExtensions: withClipLoop({}, { periodFrames: PERIOD, offsetFrames: 0 }),
		});
		const guideClip = createAudioClip({ id: 'guide', sourceId: guide.id, timelineStartFrame: GUIDE_START, durationFrames: GUIDE_FRAMES });
		const loopTrack = createAudioTrack({ id: 'repeated-voice', clipIds: [loop.id] });
		const project = createSoundscaperProject({ id: 'loop-split-microfades', sampleRate: RATE, sources: [source, guide], clips: [loop, guideClip],
			tracks: [loopTrack, createAudioTrack({ id: 'guide-track', clipIds: [guideClip.id] })],
		});
		const loopPcm = new Float32Array(PERIOD).fill(0.25);
		loopPcm[0] = -0;
		const guidePcm = createFixtureSamples(GUIDE_FRAMES, (index) => index === 0 ? -0 : (index % 23 - 9) / 64);
		await fixture.open(project, new Map([[source.id, [loopPcm]], [guide.id, [guidePcm]]]));
		await controller.actions.preferences.update({ editing: { applyMicrofadesToNewClips: microfades } });
		await controller.actions.timeline.setExactSelection(CUT, CUT, { trackIds: [loopTrack.id] });
		controller.actions.transport.seek(CUT);
		const opening = clipboardProject(controller.project);
		const renderFrames = GUIDE_START + GUIDE_FRAMES;
		const original = await fixture.render(renderFrames);
		assert.ok(original[0]![CUT - 1]! > 0.1);
		await controller.actions.edit.split(loop.id);
		const edited = clipboardProject(controller.project);
		const fragments = edited.clips.filter(({ sourceId }) => sourceId === source.id);
		assert.deepEqual(fragments.map(({ timelineStartFrame, durationFrames, sourceStartFrame, sourceDurationFrames }) => (
			[timelineStartFrame, durationFrames, sourceStartFrame, sourceDurationFrames]
		)), [[0, CUT, 0, PERIOD], [CUT, DURATION - CUT, 0, PERIOD]]);
		assert.deepEqual(fragments.map(readClipLoop), [{ periodFrames: PERIOD, offsetFrames: 0 }, { periodFrames: PERIOD, offsetFrames: CUT % PERIOD }]);
		assert.equal(fragments[0]?.id, loop.id);
		const rendered = await fixture.render(renderFrames);
		assertPcmChannelsEqual(rendered.map(channel => channel.subarray(0, CUT - 96)),
			original.map(channel => channel.subarray(0, CUT - 96)), 'exact material before the new cut fade');
		assertPcmChannelsEqual(rendered.map(channel => channel.subarray(GUIDE_START)),
			original.map(channel => channel.subarray(GUIDE_START)), 'independent guide rendering');
		if (microfades) assert.ok(Math.abs(rendered[0]![CUT - 1]!) < 0.004, `the earlier clip tapers to its new boundary, got ${String(rendered[0]![CUT - 1])}`);
		else assert.equal(rendered[0]![CUT - 1], original[0]![CUT - 1]);
		const amount = microfades ? 96 : 0;
		assert.deepEqual(fragments.map(({ fadeInFrames, fadeOutFrames }) => [fadeInFrames, fadeOutFrames]), [[0, amount], [amount, amount]]);
		assertPcmChannelsEqual(await readCustodyPcm(store, source), [loopPcm], 'signed-zero loop source PCM');
		assertPcmChannelsEqual(await readCustodyPcm(store, guide), [guidePcm], 'signed-zero guide source PCM');
		await controller.actions.edit.undo();
		assert.deepEqual(clipboardProject(controller.project).clips, opening.clips);
		await controller.actions.edit.redo();
		assert.deepEqual(clipboardProject(controller.project).clips, edited.clips);
	});
}
