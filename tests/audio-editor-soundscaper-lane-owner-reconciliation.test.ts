/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { AutomationLaneV21 } from '../src/common/editor/automation-lane-v21.ts';
import type { MixerEdgeV21, MixerStripV21 } from '../src/common/editor/mixer-graph-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const RATE = 48_000;
const FRAMES = 256;
const MASTER = { kind: 'master' } as const;

void test('reopened clip rename with Master automation skips unrelated lane owner work', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, store } = fixture;
	const voice = createAudioSource({ id: 'dialogue-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 2 });
	const guide = createAudioSource({ id: 'guide-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 2 });
	const scene = createAudioClip({ id: 'dialogue', title: 'Uncut take', sourceId: voice.id, durationFrames: FRAMES });
	const reference = createAudioClip({ id: 'guide', sourceId: guide.id, timelineStartFrame: FRAMES, durationFrames: FRAMES });
	const dialogueTrack = createAudioTrack({ id: 'programme', clipIds: [scene.id] });
	const guideTrack = createAudioTrack({ id: 'guide-track', clipIds: [reference.id] });
	const base = createSoundscaperProject({ id: 'master-lane-owner-scope', sampleRate: RATE,
		sources: [voice, guide], clips: [scene, reference], tracks: [dialogueTrack, guideTrack] });
	const groups = Array.from({ length: 64 }, (_, index): MixerStripV21 => ({ id: `group-${String(index)}`,
		name: `Unrelated group ${String(index)}`, color: '#808080', channelCount: 2, gain: 1, pan: 0,
		mute: false, solo: false, collapsed: false, effectsActive: true, effects: [] }));
	const returns = groups.map((group): MixerEdgeV21 => ({
		id: `return-${group.id}`, kind: 'assignment', source: { kind: 'mixer-node', id: group.id },
		destination: MASTER, position: 'post-fader', level: 1, enabled: true, channelMap: [1, 0],
	}));
	const master = lane('main-gain', { kind: 'strip', strip: MASTER, parameterId: 'gain' });
	const project = createSoundscaperProject({ ...base,
		mixer: { ...base.mixer, groups, edges: [...base.mixer.edges, ...returns] }, automationLanes: [master] });
	const dialoguePcm = [new Float32Array(FRAMES).fill(0.25), new Float32Array(FRAMES).fill(-0.125)];
	const guideLeft = createFixtureSamples(FRAMES, (frame) => frame === 0 ? -0 : (frame % 23 - 9) / 64);
	const guidePcm = [guideLeft, guideLeft.map(sample => sample * -0.5)];
	await fixture.open(project, new Map([[voice.id, dialoguePcm], [guide.id, guidePcm]]));
	const opening = clipboardProject(controller.project);
	const mix = await fixture.render(FRAMES * 2);
	assert.deepEqual(mix.map(channel => channel[FRAMES / 2]), [0.125, -0.0625]);
	const returnIds = new Set(returns.map(({ id }) => id));
	const ownerIds = new Set([dialogueTrack.id, guideTrack.id, ...groups.map(({ id }) => id), ...opening.mixer.edges.map(({ id }) => id)]);
	const freeze = Object.freeze;
	const mapSet = Map.prototype.set;
	const setAdd = Set.prototype.add;
	let unrelatedRouteCopies = 0;
	let validationOwnerEntries = 0;
	const recordOwner = (id: unknown): void => {
		if (typeof id === 'string' && ownerIds.has(id) && new Error().stack?.includes('at validateAutomationLanes')) validationOwnerEntries += 1;
	};
	const indexedMap = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, id: unknown, owner: unknown) {
		recordOwner(id);
		return mapSet.call(this, id, owner);
	});
	const indexedSet = context.mock.method(Set.prototype, 'add', function (this: Set<unknown>, id: unknown) {
		recordOwner(id);
		return setAdd.call(this, id);
	});
	const observed = context.mock.method(Object, 'freeze', (value: unknown) => {
		if (value && typeof value === 'object' && 'id' in value && typeof value.id === 'string' && returnIds.has(value.id)) {
			const stack = new Error().stack;
			if (stack?.includes('at normalizeEdge') && stack.includes('at reconcileLanesAfterInheritedCommand')) ++unrelatedRouteCopies;
		}
		return freeze(value);
	});
	try { await controller.actions.clip.update(scene.id, { title: 'Dialogue pickup' }); }
	finally { observed.mock.restore(); indexedSet.mock.restore(); indexedMap.mock.restore(); }
	const renamed = clipboardProject(controller.project);
	assert.deepEqual(renamed.clips, opening.clips.map(clip => clip.id === scene.id ? { ...clip, title: 'Dialogue pickup' } : clip));
	assert.deepEqual(renamed.mixer, opening.mixer);
	assert.deepEqual(renamed.automationLanes, opening.automationLanes);
	assertPcmChannelsEqual(await fixture.render(FRAMES * 2), mix, 'exact automated mix after rename');
	assertPcmChannelsEqual(await readCustodyPcm(store, guide), guidePcm, 'original signed-zero guide PCM');

	const retired = groups[0]!, surviving = groups[1]!, retiredReturn = returns[0]!;
	const removedBus = lane('retired-gain', { kind: 'strip', strip: { kind: 'mixer-node', id: retired.id }, parameterId: 'gain' });
	const removedRoute = lane('retired-return', { kind: 'edge', edgeId: retiredReturn.id, parameterId: 'level' });
	const retainedBus = lane('unrelated-gain', { kind: 'strip', strip: { kind: 'mixer-node', id: surviving.id }, parameterId: 'gain' });
	for (const entry of [removedBus, removedRoute, retainedBus]) {
		await controller.actions.edit.commit({ type: 'automation-lane/set', laneId: entry.id, expected: null, lane: entry });
	}
	await controller.actions.mixer.removeBus('group', retired.id);
	const edited = clipboardProject(controller.project);
	assert.deepEqual(edited.automationLanes, [master, retainedBus]);
	assert.deepEqual(edited.mixer.edges, opening.mixer.edges.filter(edge => edge.id !== retiredReturn.id));
	assertPcmChannelsEqual(await fixture.render(FRAMES * 2), mix, 'exact automated mix with unrelated bus retired');
	assert.equal(unrelatedRouteCopies, 0);
	context.diagnostic(`${String(validationOwnerEntries)} unrelated owner index entries during production lane validation`);
	assert.equal(validationOwnerEntries, 0);
});

function lane(id: string, address: AutomationLaneV21['address']): AutomationLaneV21 {
	return { id, address, timebase: 'absolute-samples', points: [{ id: `${id}-start`, position: 0, value: 0.5 }], segments: [] };
}
