/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateAutomationLaneAtFrameV21 } from '../src/common/editor/automation-lane-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperAutomationControllerBinding } from '../src/soundscaper/editor-automation-controller.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;
const GUIDE_START = 1_280;
const GUIDE_FRAMES = 128;
const LANE_ID = 'programme-gain';

void test('changing musical Touch values at one frame reuses the captured beat and readback', async context => {
	const { controller, store, open, render } = await audioRenderCustody(context);
	const recording = createAudioSource({ id: 'performance-body', frameCount: 2 * SAMPLE_RATE, sampleRate: SAMPLE_RATE, channelCount: 1 });
	const guide = createAudioSource({ id: 'guide-body', frameCount: GUIDE_FRAMES, sampleRate: SAMPLE_RATE, channelCount: 1 });
	const clip = createAudioClip({ id: 'performance', sourceId: recording.id, durationFrames: recording.frameCount });
	const guideClip = createAudioClip({ id: 'guide', sourceId: guide.id, timelineStartFrame: GUIDE_START, durationFrames: GUIDE_FRAMES });
	const project = createSoundscaperProject({ id: 'musical-touch', sampleRate: SAMPLE_RATE,
		sources: [recording, guide], clips: [clip, guideClip],
		tracks: [createAudioTrack({ id: 'programme', clipIds: [clip.id] }), createAudioTrack({ id: 'guide', clipIds: [guideClip.id] })],
		tempoMap: { mode: 'musical', events: [
			{ id: 'start-clock', beat: { num: 0, den: 1 }, bpm: 120 },
			{ id: 'slower-clock', beat: { num: 1, den: 100 }, bpm: 60 },
		] },
		automationLanes: [{
			id: LANE_ID, address: { kind: 'strip', strip: { kind: 'track', id: 'programme' }, parameterId: 'gain' },
			timebase: 'musical-beats', points: [
				{ id: 'opening', position: { num: 0, den: 1 }, value: 0.5 },
				{ id: 'ending', position: { num: 1, den: 20 }, value: 0.75 },
			], segments: [{ kind: 'linear' }],
		}],
	});
	const pcm = createFixtureSamples(recording.frameCount, (index) => index === 0 ? -0 : index < 1_024 ? 0.5 : 0);
	const guidePcm = createFixtureSamples(GUIDE_FRAMES, (index) => index === 0 ? -0 : (index % 17 - 8) / 32);
	await open(project, new Map([[recording.id, [pcm]], [guide.id, [guidePcm]]]));
	const original = clipboardProject(controller.project);
	const originalMix = await render(GUIDE_START + GUIDE_FRAMES);
	const binding = createSoundscaperAutomationControllerBinding(controller);
	const automation = binding.actions;
	let frame = 128;
	const clock = context.mock.method(controller.engine, 'getPositionFrames', () => frame);
	let repeatedBeatSearches = 0;
	let newFrameBeatSearches = 0;
	try {
		await controller.actions.transport.playPause();
		assert.equal(controller.engine.getState().state, 'playing');
		automation.setMode('touch', LANE_ID);
		const pointer = automation.beginGesture(LANE_ID, 0.5);
		const floor = Math.floor;
		const observed = context.mock.method(Math, 'floor', (value: number) => {
			const stack = new Error().stack ?? '';
			if (stack.includes('timeline-tempo-inverse.ts') && stack.includes('at appendSample')) {
				if (frame === 128) repeatedBeatSearches++;
				else newFrameBeatSearches++;
			}
			return floor(value);
		});
		try {
			for (let move = 0; move < 64; move++) {
				const value = 0.25 + move / 256;
				const preview = automation.previewGesture(pointer, value);
				assert.ok(preview && typeof preview === 'object' && 'value' in preview);
				assert.equal(preview.value, value);
			}
			assert.equal(automation.getSnapshot().capturePointCount, 1);
			frame = 384;
			void automation.previewGesture(pointer, 0.375);
		} finally { observed.mock.restore(); }
		frame = 640;
		const release = automation.releaseGesture(pointer, 0.25);
		assert.ok(release && typeof release === 'object' && 'committed' in release && release.committed === true);
	} finally {
		try { binding.dispose(); await controller.actions.transport.stop(); }
		finally { clock.mock.restore(); }
	}
	const authored = clipboardProject(controller.project);
	assert.equal(authored.revision, original.revision + 1);
	const lane = authored.automationLanes[0];
	assert.ok(lane);
	assert.equal(lane.timebase, 'musical-beats');
	const options = { sampleRate: SAMPLE_RATE, tempoMap: authored.tempoMap };
	assert.equal(evaluateAutomationLaneAtFrameV21(lane, 128, options), 0.25 + 63 / 256);
	assert.equal(evaluateAutomationLaneAtFrameV21(lane, 384, options), 0.375);
	assert.equal(evaluateAutomationLaneAtFrameV21(lane, 640, options), 0.25);
	const newMix = await render(GUIDE_START + GUIDE_FRAMES);
	assert.notEqual(newMix[0]?.[512], originalMix[0]?.[512]);
	assertPcmChannelsEqual(newMix.map(channel => channel.subarray(GUIDE_START)),
		originalMix.map(channel => channel.subarray(GUIDE_START)), 'unchanged independent guide audio');
	assertPcmChannelsEqual(await readCustodyPcm(store, recording), [pcm], 'untouched programme signed-zero PCM');
	assertPcmChannelsEqual(await readCustodyPcm(store, guide), [guidePcm], 'untouched guide signed-zero PCM');
	await controller.actions.edit.undo();
	assert.deepEqual(clipboardProject(controller.project).automationLanes, original.automationLanes);
	assertPcmChannelsEqual(await render(GUIDE_START + GUIDE_FRAMES), originalMix, 'Undo restores exact readback');
	context.diagnostic(`Musical beat searches at a held frame: ${String(repeatedBeatSearches)}; after the playhead moves: ${String(newFrameBeatSearches)}`);
	assert.equal(newFrameBeatSearches, 2);
	assert.equal(repeatedBeatSearches, 0);
});
