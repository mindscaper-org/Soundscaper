/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { designValueToPan, panToDesignValue } from '../src/common/editor/design-system-adapters/control-values.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperAutomationControllerBinding } from '../src/soundscaper/editor-automation-controller.ts';
import { validateSoundscaperProject } from '../src/soundscaper/editor-project-validation.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { PanKnob } from '../vendor/audacity-design-system/components/src/PanKnob/PanKnob.tsx';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { installReactTestDom, reactProps } from './helpers/react-test-dom.ts';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;
const PAN = -0.0125;
const LANE_ID = 'voice-pan';
const GUIDE_START = 768;
const GUIDE_FRAMES = 256;

void test('Touch automation records positive zero when the reopened Pan knob rounds to negative zero', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, store } = fixture;
	const voice = createAudioSource({ id: 'voice-pcm', sampleRate: SAMPLE_RATE, frameCount: 2 * SAMPLE_RATE, channelCount: 2 });
	const guide = createAudioSource({ id: 'guide-pcm', sampleRate: SAMPLE_RATE, frameCount: GUIDE_FRAMES, channelCount: 1 });
	const voiceClip = createAudioClip({ id: 'voice', sourceId: voice.id, durationFrames: voice.frameCount });
	const guideClip = createAudioClip({ id: 'guide', sourceId: guide.id, timelineStartFrame: GUIDE_START, durationFrames: GUIDE_FRAMES });
	const project = createSoundscaperProject({ id: 'pan-centre', sampleRate: SAMPLE_RATE, sources: [voice, guide], clips: [voiceClip, guideClip],
		tracks: [createAudioTrack({ id: 'programme', pan: PAN, clipIds: [voiceClip.id] }), createAudioTrack({ id: 'guide-track', clipIds: [guideClip.id] })],
		automationLanes: [{ id: LANE_ID, address: { kind: 'strip', strip: { kind: 'track', id: 'programme' }, parameterId: 'pan' },
			timebase: 'absolute-samples', points: [{ id: 'opening', position: 0, value: PAN }], segments: [] }],
	});
	const voicePcm = [new Float32Array(voice.frameCount).fill(0.125), new Float32Array(voice.frameCount).fill(0.375)];
	voicePcm[0]![0] = -0;
	const guidePcm = [createFixtureSamples(GUIDE_FRAMES, (frame) => frame === 0 ? -0 : (frame % 23 - 9) / 64)];
	await fixture.open(project, new Map([[voice.id, voicePcm], [guide.id, guidePcm]]));
	const opening = clipboardProject(controller.project);
	const [programme] = opening.tracks;
	assert.ok(programme?.type === 'audio');
	const before = await fixture.render(GUIDE_START + GUIDE_FRAMES);
	const binding = createSoundscaperAutomationControllerBinding(controller);
	const automation = binding.actions;
	const dom = installReactTestDom();
	const globals = globalThis as typeof globalThis & { React?: typeof React; IS_REACT_ACT_ENVIRONMENT?: boolean };
	const previousReact = globals.React;
	const previousAct = globals.IS_REACT_ACT_ENVIRONMENT;
	globals.React = React;
	globals.IS_REACT_ACT_ENVIRONMENT = true;
	const root = createRoot(dom.container as unknown as Element);
	let position = 0;
	const clock = context.mock.method(controller.engine, 'getPositionFrames', () => position);
	let gesture: ReturnType<typeof automation.beginGesture> | undefined;
	let release: unknown;
	const rawValues: number[] = [];
	try {
		await controller.actions.transport.playPause();
		assert.equal(controller.engine.getState().state, 'playing');
		automation.setMode('touch', LANE_ID);
		await act(async () => { root.render(<PanKnob value={panToDesignValue(programme.pan)}
			onGestureStart={value => { gesture = automation.beginGesture(LANE_ID, designValueToPan(value)); }}
			onChange={value => {
				rawValues.push(value);
				assert.ok(gesture);
				void automation.previewGesture(gesture, designValueToPan(value));
			}}
			onGestureEnd={value => {
				assert.ok(gesture);
				release = automation.releaseGesture(gesture, designValueToPan(value));
			}} />); });
		const knob = dom.one('.knob');
		Object.assign(knob, { setPointerCapture() {}, hasPointerCapture() { return true; }, releasePointerCapture() {} });
		const pointer = { pointerId: 1, button: 0, buttons: 1, pointerType: 'mouse', isPrimary: true, currentTarget: knob,
			clientX: 30, clientY: 30, preventDefault() {}, stopPropagation() {} };
		await act(async () => {
			position = 128;
			reactProps(knob).onPointerDown?.(pointer);
			const active = gesture;
			assert.ok(active);
			assert.throws(() => automation.previewGesture(active, Infinity), /finite canonical number/u);
			assert.throws(() => automation.previewGesture(active, 1.01), /outside its parameter range/u);
			position = 256;
			reactProps(knob).onPointerMove?.({ ...pointer, clientX: 31 });
			position = 384;
			reactProps(knob).onPointerUp?.({ ...pointer, clientX: 31, buttons: 0 });
			await release;
		});
		assert.deepEqual(rawValues, [-0]);
		assert.equal(automation.getSnapshot().active, false);
	} finally {
		try { binding.dispose(); await controller.actions.transport.stop(); }
		finally {
			clock.mock.restore();
			await act(async () => { root.unmount(); });
			globals.React = previousReact;
			globals.IS_REACT_ACT_ENVIRONMENT = previousAct;
			dom.restore();
		}
	}
	const edited = clipboardProject(controller.project);
	const [lane] = edited.automationLanes;
	assert.ok(lane);
	assert.equal(lane.points.find(({ position }) => position === 384)?.value, 0);
	assert.ok(lane.points.every(({ value }) => !Object.is(value, -0)));
	assert.equal(edited.revision, opening.revision + 1);
	assert.deepEqual(edited.tracks, opening.tracks);
	assert.throws(() => validateSoundscaperProject({ ...edited,
		automationLanes: [{ ...lane, points: lane.points.map(point => point.position === 384 ? { ...point, value: -0 } : point) }],
	}), /negative zero|canonical/u);
	const rendered = await fixture.render(GUIDE_START + GUIDE_FRAMES);
	assert.deepEqual(rendered.map(channel => channel[320]), [0.125, 0.375]);
	assertPcmChannelsEqual(rendered.map(channel => channel.subarray(GUIDE_START)), before.map(channel => channel.subarray(GUIDE_START)),
		'unchanged independent guide and restored pan');
	assertPcmChannelsEqual(await readCustodyPcm(store, voice), voicePcm, 'unchanged signed-zero programme');
	assertPcmChannelsEqual(await readCustodyPcm(store, guide), guidePcm, 'unchanged signed-zero guide');
	await controller.actions.project.save();
	assert.deepEqual(clipboardProject(await store.loadProject(edited.id)).automationLanes, edited.automationLanes);
	await controller.actions.edit.undo();
	assert.deepEqual(clipboardProject(controller.project).automationLanes, opening.automationLanes);
	assertPcmChannelsEqual(await fixture.render(GUIDE_START + GUIDE_FRAMES), before, 'Undo restores exact original stereo mix');
});
