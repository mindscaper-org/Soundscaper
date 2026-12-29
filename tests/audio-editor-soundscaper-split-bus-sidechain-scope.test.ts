/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createEffect } from '../src/common/editor/effects.js';
import type { MixerEdgeV21, MixerStripV21 } from '../src/common/editor/mixer-graph-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const RATE = 48_000;
const FRAMES = 256;
const CUT = 128;
const GUIDE_START = 512;
const UNRELATED_BUSES = 64;

function bus(id: string, effects: MixerStripV21['effects']): MixerStripV21 {
	return { id, name: id, color: 'auto', channelCount: 2, gain: 1, pan: 0, mute: false, solo: false, collapsed: false,
		effectsActive: true, effects };
}

void test('splitting a reopened clip checks only mixer bus racks used as sidechain destinations', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, store } = fixture;
	const programme = createAudioSource({ id: 'programme-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 2 });
	const key = createAudioSource({ id: 'detector-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 1 });
	const guide = createAudioSource({ id: 'guide-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 2 });
	const scene = createAudioClip({ id: 'scene', sourceId: programme.id, durationFrames: FRAMES });
	const detector = createAudioClip({ id: 'key-clip', sourceId: key.id, durationFrames: FRAMES });
	const guideClip = createAudioClip({ id: 'guide-clip', sourceId: guide.id, timelineStartFrame: GUIDE_START, durationFrames: FRAMES });
	const dialogueTrack = createAudioTrack({ id: 'dialogue-track', clipIds: [scene.id] });
	const detectorTrack = createAudioTrack({ id: 'key-track', clipIds: [detector.id], mute: true });
	const guideTrack = createAudioTrack({ id: 'guide-track', clipIds: [guideClip.id] });
	const base = createSoundscaperProject({ id: 'split-keyed-mixer-bus', sampleRate: RATE, sources: [programme, key, guide],
		clips: [scene, detector, guideClip], tracks: [dialogueTrack, detectorTrack, guideTrack] });
	const gates = [-12, -40].map((threshold, index) => createEffect('gate', { id: `addressed-bus-gate-${String(index)}`,
		params: { threshold, attack: 0, hold: 0.1, release: 0.01, rangeDb: -80 } }));
	const target = bus('dialogue-bus', gates);
	const unrelated = createFixtureArray(UNRELATED_BUSES, (index) => bus(`guide-bus-${String(index)}`,
		[createEffect('highpass', { id: `unaddressed-bus-filter-${String(index)}` })]));
	const guideBus = unrelated[0];
	assert.ok(guideBus);
	const groups = [target, ...unrelated];
	const detectors: MixerEdgeV21[] = gates.map(({ id }, index) => ({ id: `bus-key-${String(index)}`, kind: 'sidechain',
		source: { kind: 'track', id: detectorTrack.id }, destination: { kind: 'effect-sidechain', strip: { kind: 'mixer-node', id: target.id }, effectId: id },
		position: 'pre-fader', level: index === 0 ? 0.75 : 0.5, enabled: true, channelMap: [0, 0] }));
	const returns: MixerEdgeV21[] = groups.map(({ id }) => ({ id: `${id}-out`, kind: 'assignment', source: { kind: 'mixer-node', id },
		destination: { kind: 'master' }, position: 'post-fader', level: 1, enabled: true, channelMap: [0, 1] }));
	const edges = base.mixer.edges.map(edge => edge.source.kind === 'track' && (edge.source.id === dialogueTrack.id || edge.source.id === guideTrack.id)
		? { ...edge, destination: { kind: 'mixer-node' as const, id: edge.source.id === dialogueTrack.id ? target.id : guideBus.id } } : edge);
	const project = createSoundscaperProject({ ...base, mixer: { ...base.mixer, groups, edges: [...edges, ...returns, ...detectors] },
		automationLanes: detectors.map(({ id, level }) => ({ id: `${id}-level`, timebase: 'absolute-samples',
			address: { kind: 'edge', edgeId: id, parameterId: 'level' }, points: [{ id: `${id}-point`, position: 0, value: level }], segments: [],
		})),
	});
	const programmePcm = [new Float32Array(FRAMES).fill(0.125), new Float32Array(FRAMES).fill(-0.0625)];
	const keyPcm = [new Float32Array(FRAMES).fill(0.25)];
	const guideLeft = createFixtureSamples(FRAMES, (frame) => frame === 5 ? -0 : (frame % 23 - 9) / 64);
	const guidePcm = [guideLeft, guideLeft.map(sample => sample * -0.5)];
	await fixture.open(structuredClone(project), new Map([[programme.id, programmePcm], [key.id, keyPcm], [guide.id, guidePcm]]));
	await controller.actions.preferences.update({ editing: { applyMicrofadesToNewClips: false } });
	await controller.actions.timeline.setExactSelection(CUT, CUT, { trackIds: [dialogueTrack.id] });
	controller.actions.transport.seek(CUT);
	const opening = clipboardProject(controller.project);
	const before = await fixture.render(GUIDE_START + FRAMES);
	const add = Set.prototype.add;
	let unrelatedEffects = 0;
	let addressedEffects = 0;
	const observed = context.mock.method(Set.prototype, 'add', function observeKeyedBusEffects(this: Set<unknown>, value: unknown) {
		if (typeof value === 'string' && (value.startsWith('unaddressed-bus-filter-') || value.startsWith('addressed-bus-gate-'))
			&& new Error().stack?.includes('at edgeIsLive')) {
			if (value.startsWith('unaddressed-bus-filter-')) unrelatedEffects++;
			else addressedEffects++;
		}
		return add.call(this, value);
	});
	try { await controller.actions.edit.split(scene.id); }
	finally { observed.mock.restore(); }
	const split = clipboardProject(controller.project);
	assert.deepEqual(split.clips.filter(clip => clip.sourceId === programme.id).map(clip => [clip.timelineStartFrame, clip.durationFrames, clip.sourceStartFrame]),
		[[0, CUT, 0], [CUT, FRAMES - CUT, CUT]]);
	assert.deepEqual(split.mixer, opening.mixer);
	assert.deepEqual(split.automationLanes, opening.automationLanes);
	assertPcmChannelsEqual(await fixture.render(GUIDE_START + FRAMES), before, 'identical keyed programme and guide after Split');
	const [removed, retained] = detectors;
	assert.ok(removed && retained);
	await controller.actions.effects.remove('group', target.id, gates[0]!.id);
	const edited = clipboardProject(controller.project);
	assert.deepEqual(edited.mixer.edges, split.mixer.edges.filter(edge => edge.id !== removed.id));
	assert.deepEqual(edited.automationLanes, split.automationLanes.filter(lane => lane.id !== `${removed.id}-level`));
	assert.deepEqual(edited.mixer.edges.find(edge => edge.id === retained.id), retained);
	const unblocked = await fixture.render(GUIDE_START + FRAMES);
	assert.ok(Math.abs(unblocked[0]![160]!) > Math.abs(before[0]![160]!) * 10);
	assertPcmChannelsEqual(unblocked.map(channel => channel.subarray(GUIDE_START)), before.map(channel => channel.subarray(GUIDE_START)), 'unchanged guide mix');
	assertPcmChannelsEqual(await readCustodyPcm(store, programme), programmePcm, 'stored programme');
	assertPcmChannelsEqual(await readCustodyPcm(store, guide), guidePcm, 'stored signed-zero guide');
	await controller.actions.edit.undo();
	assert.deepEqual(clipboardProject(controller.project).mixer, split.mixer);
	await controller.actions.edit.redo();
	assert.deepEqual(clipboardProject(controller.project).mixer, edited.mixer);
	assert.equal(addressedEffects, gates.length);
	context.diagnostic(`${String(unrelatedEffects)} unrelated mixer bus effect entries during Split`);
	assert.equal(unrelatedEffects, 0);
});
