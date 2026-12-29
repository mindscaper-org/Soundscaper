/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createEffect } from '../src/common/editor/effects.js';
import type { MixerEdgeV21 } from '../src/common/editor/mixer-graph-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const RATE = 48_000;
const FRAMES = 256;
const GUIDE_START = 512;

void test('reopened clip rename checks only racks addressed by live sidechains', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, store } = fixture;
	const programme = createAudioSource({ id: 'programme-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 2 });
	const key = createAudioSource({ id: 'key-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 1 });
	const guide = createAudioSource({ id: 'guide-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 2 });
	const scene = createAudioClip({ id: 'scene', title: 'Uncut take', sourceId: programme.id, durationFrames: FRAMES });
	const keyClip = createAudioClip({ id: 'detector', sourceId: key.id, durationFrames: FRAMES });
	const guideClip = createAudioClip({ id: 'guide', sourceId: guide.id, timelineStartFrame: GUIDE_START, durationFrames: FRAMES });
	const gates = [-12, -40].map((threshold, index) => createEffect('gate', { id: `addressed-gate-${String(index)}`,
		params: { threshold, attack: 0, hold: 0.1, release: 0.01, rangeDb: -80 } }));
	const guides = createFixtureArray(64, (index) => createAudioTrack({ id: `guide-track-${String(index)}`,
		clipIds: index === 0 ? [guideClip.id] : [],
		effects: [createEffect('highpass', { id: `guide-insert-${String(index)}` })] }));
	const dialogue = createAudioTrack({ id: 'dialogue', clipIds: [scene.id], effectsActive: true, effects: gates });
	const detector = createAudioTrack({ id: 'key', clipIds: [keyClip.id], mute: true });
	const base = createSoundscaperProject({ id: 'scoped-clip-sidechain-racks', sampleRate: RATE,
		sources: [programme, key, guide], clips: [scene, keyClip, guideClip], tracks: [dialogue, detector, ...guides],
	});
	const sidechains: MixerEdgeV21[] = gates.map(({ id }, index) => ({ id: `detector-route-${String(index)}`, kind: 'sidechain',
		source: { kind: 'track', id: detector.id }, destination: { kind: 'effect-sidechain', strip: { kind: 'track', id: dialogue.id }, effectId: id },
		position: 'pre-fader', level: index === 0 ? 0.75 : 0.5, enabled: true, channelMap: [0, 0],
	}));
	const project = createSoundscaperProject({ ...base, mixer: { ...base.mixer, edges: [...base.mixer.edges, ...sidechains] },
		automationLanes: sidechains.map(({ id, level }) => ({ id: `${id}-level`, timebase: 'absolute-samples',
			address: { kind: 'edge', edgeId: id, parameterId: 'level' },
			points: [{ id: `${id}-point`, position: 0, value: level }], segments: [],
		})),
	});
	const programmePcm = [new Float32Array(FRAMES).fill(0.125), new Float32Array(FRAMES).fill(-0.0625)];
	const keyPcm = [new Float32Array(FRAMES).fill(0.25)];
	const guideLeft = createFixtureSamples(FRAMES, (frame) => frame === 0 ? -0 : (frame % 23 - 9) / 64);
	const guidePcm = [guideLeft, guideLeft.map(sample => sample * -0.5)];
	await fixture.open(project, new Map([[programme.id, programmePcm], [key.id, keyPcm], [guide.id, guidePcm]]));
	const opening = clipboardProject(controller.project);
	const render = await fixture.render(GUIDE_START + FRAMES);
	const add = Set.prototype.add;
	let guideInserts = 0;
	let addressedInserts = 0;
	const observation = context.mock.method(Set.prototype, 'add', function (this: Set<unknown>, value: unknown) {
		if (typeof value === 'string' && (value.startsWith('guide-insert-') || value.startsWith('addressed-gate-'))
			&& new Error().stack?.includes('at edgeIsLive')) {
			if (value.startsWith('guide-insert-')) guideInserts++;
			else addressedInserts++;
		}
		return add.call(this, value);
	});
	try { await controller.actions.clip.update(scene.id, { title: 'Dialogue pickup' }); }
	finally { observation.mock.restore(); }
	const renamed = clipboardProject(controller.project);
	assert.deepEqual(renamed.clips, opening.clips.map(clip => clip.id === scene.id ? { ...clip, title: 'Dialogue pickup' } : clip));
	assert.deepEqual(renamed.mixer, opening.mixer);
	assert.deepEqual(renamed.automationLanes, opening.automationLanes);
	assertPcmChannelsEqual(await fixture.render(GUIDE_START + FRAMES), render, 'same keyed programme and guides after rename');
	const [removed, retained] = sidechains;
	assert.ok(removed && retained);
	await controller.actions.effects.remove('track', dialogue.id, gates[0]!.id);
	const edited = clipboardProject(controller.project);
	assert.deepEqual(edited.mixer.edges, renamed.mixer.edges.filter(edge => edge.id !== removed.id));
	assert.deepEqual(edited.automationLanes, renamed.automationLanes.filter(lane => lane.id !== `${removed.id}-level`));
	assert.deepEqual(edited.mixer.edges.find(edge => edge.id === retained.id), retained);
	const openedGate = await fixture.render(GUIDE_START + FRAMES);
	assert.ok(Math.abs(openedGate[0]![160]!) > Math.abs(render[0]![160]!) * 10, 'removing the closed gate leaves signal through the second gate');
	assertPcmChannelsEqual(openedGate.map(channel => channel.subarray(GUIDE_START)), render.map(channel => channel.subarray(GUIDE_START)), 'unrelated rendered guide');
	assertPcmChannelsEqual(await readCustodyPcm(store, programme), programmePcm, 'original dialogue PCM');
	assertPcmChannelsEqual(await readCustodyPcm(store, guide), guidePcm, 'original guide PCM');
	await controller.actions.edit.undo();
	assert.deepEqual(clipboardProject(controller.project).mixer, renamed.mixer);
	await controller.actions.edit.redo();
	assert.deepEqual(clipboardProject(controller.project).mixer, edited.mixer);
	assert.equal(addressedInserts, gates.length, 'both edges query the same two-insert rack');
	assert.equal(guideInserts, 0, 'unaddressed guide racks should be skipped');
});
