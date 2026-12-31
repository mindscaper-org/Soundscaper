/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createEffect } from '../src/common/editor/effects.js';
import type { MixerEdgeV21, MixerStripV21 } from '../src/common/editor/mixer-graph-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { removeSoundscaperRoutingItem } from '../src/common/editor/ui/workspace/soundscaper-routing-graph-candidates.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const RATE = 48_000;
const FRAMES = 8_192;

void test('deleting an Auto Duck connection or detector folder keeps the project playable', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller } = fixture;
	const programme = createAudioSource({ id: 'programme', frameCount: FRAMES, channelCount: 1 });
	const key = createAudioSource({ id: 'detector', frameCount: FRAMES, channelCount: 1 });
	const voiceClip = createAudioClip({ id: 'voice-clip', sourceId: programme.id, durationFrames: FRAMES });
	const keyClip = createAudioClip({ id: 'key-clip', sourceId: key.id, durationFrames: FRAMES });
	const voice = createAudioTrack({ id: 'voice', clipIds: [voiceClip.id], effectsActive: true });
	const detector = createAudioTrack({ id: 'key', clipIds: [keyClip.id], mute: true });
	const guideTrack = createAudioTrack({ id: 'guide' });
	const project = createSoundscaperProject({ id: 'removed-routing-detector', sources: [programme, key],
		tracks: [voice, detector, guideTrack], clips: [voiceClip, keyClip] });
	await fixture.open(project, new Map([[programme.id, [new Float32Array(FRAMES).fill(0.125)]],
		[key.id, [new Float32Array(FRAMES).fill(0.5)]]]));
	const effect = createEffect('audacity-auto-duck', { id: 'auto-duck', context: { controlTrackId: detector.id },
		params: { duckAmountDb: -12, thresholdDb: -24, maximumPause: 0, outerFadeDown: 0, outerFadeUp: 0 } });
	controller.actions.edit.commit({ type: 'effect/add', scope: 'track', trackId: voice.id, effect });
	const before = clipboardProject(controller.project);
	const connection = before.mixer.edges.find(edge => edge.kind === 'sidechain');
	assert.ok(connection);
	const attenuated = (await fixture.render(FRAMES))[0][FRAMES / 2];
	const { graph } = removeSoundscaperRoutingItem(before, before.mixer, { kind: 'edge', id: connection.id });
	controller.actions.edit.commit({ type: 'mixer-graph/set', expected: { ...before.mixer }, mixer: { ...graph } });
	assert.ok(!clipboardProject(controller.project).mixer.edges.some(edge => edge.kind === 'sidechain'));
	const disconnected = await fixture.render(FRAMES);
	assert.ok(Math.abs(disconnected[0][FRAMES / 2]) > 2 * Math.abs(attenuated));

	await controller.actions.clip.update(voiceClip.id, { title: 'Edited dialogue' });
	assert.ok(!clipboardProject(controller.project).mixer.edges.some(edge => edge.kind === 'sidechain'));
	assertPcmChannelsEqual(await fixture.render(FRAMES), disconnected, 'render after disconnecting and renaming');
	await controller.actions.edit.undo();
	await controller.actions.edit.undo();
	assert.deepEqual(clipboardProject(controller.project).mixer, before.mixer);

	const folderId = controller.actions.trackFolders.wrapSelection([detector.id, guideTrack.id], 'Detector folder');
	assert.ok(folderId);
	const { mixer: folderMixer } = clipboardProject(controller.project);
	const folderSource = { kind: 'mixer-node', id: folderId } as const;
	const edges = folderMixer.edges.map(edge => edge.id === connection.id ? { ...edge, source: folderSource } : edge);
	controller.actions.edit.commit({ type: 'mixer-graph/set', expected: { ...folderMixer }, mixer: { ...folderMixer, edges } });
	await controller.actions.track.remove(detector.id);
	assert.deepEqual(clipboardProject(controller.project).mixer.edges.find(edge => edge.id === connection.id)?.source, folderSource);
	await fixture.render(FRAMES);
	controller.actions.trackFolders.remove(folderId, 'promote');
	assert.ok(!clipboardProject(controller.project).mixer.edges.some(edge => edge.id === connection.id));
	assertPcmChannelsEqual(await fixture.render(FRAMES), disconnected, 'render after removing the detector folder');
	await controller.actions.edit.undo();
	assert.deepEqual(clipboardProject(controller.project).mixer.edges.find(edge => edge.id === connection.id)?.source, folderSource);
});

void test('removing an obsolete Auto Duck selector track keeps its live bus detector after Scape reopen', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, store } = fixture;
	const programme = createAudioSource({ id: 'programme-pcm', frameCount: FRAMES, sampleRate: RATE, channelCount: 1 });
	const detector = createAudioSource({ id: 'detector-pcm', frameCount: FRAMES, sampleRate: RATE, channelCount: 1 });
	const guide = createAudioSource({ id: 'guide-pcm', frameCount: FRAMES, sampleRate: RATE, channelCount: 1 });
	const programmeClip = createAudioClip({ id: 'programme-clip', sourceId: programme.id, durationFrames: FRAMES });
	const detectorClip = createAudioClip({ id: 'detector-clip', sourceId: detector.id, durationFrames: FRAMES });
	const guideClip = createAudioClip({ id: 'guide-clip', sourceId: guide.id, timelineStartFrame: FRAMES, durationFrames: FRAMES });
	const oldSelectorTrack = createAudioTrack({ id: 'old-selector' });
	const actualKey = createAudioTrack({ id: 'actual-key', clipIds: [detectorClip.id] });
	const unaffectedGuide = createAudioTrack({ id: 'guide', clipIds: [guideClip.id] });
	const duck = createEffect('audacity-auto-duck', { id: 'duck', context: { controlTrackId: oldSelectorTrack.id },
		params: { duckAmountDb: -12, thresholdDb: -24, maximumPause: 0, outerFadeDown: 0, outerFadeUp: 0 } });
	const voice = createAudioTrack({ id: 'programme', clipIds: [programmeClip.id], effectsActive: true, effects: [duck] });
	const otherRacks = createFixtureArray(24, (index) => createAudioTrack({
		id: `background-duck-${index}`, effectsActive: false, effects: [{ ...duck, id: `duck-${index}` }],
	}));
	const unrelatedTracks = createFixtureArray(64, (index) => createAudioTrack({ id: `unrelated-${index}` }));
	const base = createSoundscaperProject({ id: 'retired-duck-selector', sampleRate: RATE,
		sources: [programme, detector, guide], clips: [programmeClip, detectorClip, guideClip],
		tracks: [voice, ...otherRacks, ...unrelatedTracks, oldSelectorTrack, actualKey, unaffectedGuide],
	});
	const bus: MixerStripV21 = { id: 'control-bus', name: 'Control bus', color: '#808080', channelCount: 1,
		gain: 1, pan: 0, mute: false, solo: false, collapsed: false, effectsActive: true, effects: [] };
	const busRef = { kind: 'mixer-node', id: bus.id } as const;
	const busDetector: MixerEdgeV21 = { id: 'authored-bus-detector', kind: 'sidechain', source: busRef,
		destination: { kind: 'effect-sidechain', strip: { kind: 'track', id: voice.id }, effectId: duck.id },
		position: 'pre-fader', level: 0.75, enabled: true, channelMap: [0] };
	const otherDetectors: MixerEdgeV21[] = otherRacks.map(({ id }, index) => ({ ...busDetector, id: `detector:${id}`,
		destination: { kind: 'effect-sidechain', strip: { kind: 'track', id }, effectId: `duck-${index}` } }));
	const project = createSoundscaperProject({ ...base,
		mixer: { ...base.mixer, groups: [bus], edges: [...base.mixer.edges.map(edge => edge.source.kind === 'track' && edge.source.id === actualKey.id
			? { ...edge, destination: busRef, channelMap: [0] } : edge),
		{ id: 'silent-control-return', kind: 'assignment', source: busRef, destination: { kind: 'master' }, position: 'post-fader',
			level: 0, enabled: true, channelMap: [0, 0] }, busDetector, ...otherDetectors] },
		automationLanes: [{ id: 'bus-detector-level', timebase: 'absolute-samples',
			address: { kind: 'edge', edgeId: busDetector.id, parameterId: 'level' },
			points: [{ id: 'detector-opening', position: 0, value: 0.75 }], segments: [] }],
	});
	const programmePcm = [new Float32Array(FRAMES).fill(0.125)];
	const detectorPcm = [new Float32Array(FRAMES).fill(0.5)];
	const guidePcm = [createFixtureSamples(FRAMES, (frame) => frame === 0 ? -0 : (frame % 23 - 9) / 64)];
	await fixture.open(project, new Map([[programme.id, programmePcm], [detector.id, detectorPcm], [guide.id, guidePcm]]));
	const opening = clipboardProject(controller.project);
	const beforeRender = await fixture.render(FRAMES * 2);
	const attenuated = Math.abs(beforeRender[0][FRAMES / 2]);
	assert.ok(attenuated > 0.01 && attenuated < 0.04, 'the authored bus detector attenuates the programme');
	const some = Array.prototype.some;
	let inspectedTracks = 0;
	Array.prototype.some = function <Value>(this: Value[],
		predicate: (value: Value, index: number, array: Value[]) => unknown, thisArg?: unknown) {
		if (this.length !== opening.tracks.length || !new Error().stack?.includes('at reconcileAutoDuckControlRoutes')) {
			return some.call(this, predicate, thisArg);
		}
		return some.call(this, (value, index, array) => {
			inspectedTracks += 1;
			return predicate.call(thisArg, value, index, array);
		});
	};
	try { await controller.actions.track.remove(oldSelectorTrack.id); } finally { Array.prototype.some = some; }
	const edited = clipboardProject(controller.project);
	assert.ok(!edited.tracks.some(track => track.id === oldSelectorTrack.id));
	const target = edited.tracks.find(track => track.id === voice.id);
	assert.ok(target?.type === 'audio');
	const selector = target.effects[0]?.context;
	assert.ok(selector && typeof selector === 'object' && 'controlTrackId' in selector);
	assert.equal(selector.controlTrackId, null);
	assert.equal(target.effects[0]?.enabled, true);
	for (const { id } of otherRacks) {
		const rack = edited.tracks.find(track => track.id === id);
		assert.ok(rack?.type === 'audio');
		const control = rack.effects[0]?.context;
		assert.ok(control && typeof control === 'object' && 'controlTrackId' in control);
		assert.equal(control.controlTrackId, null);
	}
	assertPcmChannelsEqual(await fixture.render(FRAMES * 2), beforeRender, 'surviving bus detector and independent guide');
	assert.deepEqual(edited.mixer.edges, opening.mixer.edges.filter(edge => edge.source.kind !== 'track' || edge.source.id !== oldSelectorTrack.id));
	assert.deepEqual(edited.automationLanes, opening.automationLanes);
	assertPcmChannelsEqual(await readCustodyPcm(store, programme), programmePcm, 'original programme PCM');
	assertPcmChannelsEqual(await readCustodyPcm(store, detector), detectorPcm, 'original detector PCM');
	assertPcmChannelsEqual(await readCustodyPcm(store, guide), guidePcm, 'original signed-zero guide PCM');
	await controller.actions.edit.undo();
	assert.deepEqual(clipboardProject(controller.project).mixer, opening.mixer);
	await controller.actions.edit.redo();
	assert.deepEqual(clipboardProject(controller.project).mixer, edited.mixer);

	controller.actions.mixer.removeBus('group', bus.id);
	const withoutBus = clipboardProject(controller.project);
	assert.ok(!withoutBus.mixer.edges.some(edge => edge.id === busDetector.id));
	assert.deepEqual(withoutBus.automationLanes, []);
	const dryBusRender = await fixture.render(FRAMES * 2);
	assert.ok(Math.abs(dryBusRender[0][FRAMES / 2]) > 3 * attenuated);
	assertPcmChannelsEqual(dryBusRender.map(channel => channel.subarray(FRAMES)),
		beforeRender.map(channel => channel.subarray(FRAMES)), 'guide after bus removal');
	await controller.actions.edit.undo();
	assert.deepEqual(clipboardProject(controller.project).mixer, edited.mixer);

	await controller.actions.effects.update('track', voice.id, duck.id, { context: { controlTrackId: actualKey.id } });
	const rebound = clipboardProject(controller.project);
	assert.deepEqual(rebound.mixer.edges.find(edge => edge.id === busDetector.id), { ...busDetector, source: { kind: 'track', id: actualKey.id } });
	await controller.actions.track.remove(actualKey.id);
	const withoutDetector = clipboardProject(controller.project);
	const dryTarget = withoutDetector.tracks.find(track => track.id === voice.id);
	assert.ok(dryTarget?.type === 'audio');
	assert.equal(dryTarget.effects[0]?.enabled, false);
	assert.ok(!withoutDetector.mixer.edges.some(edge => edge.id === busDetector.id));
	assert.deepEqual(withoutDetector.automationLanes, []);
	const dryRender = await fixture.render(FRAMES * 2);
	assert.ok(Math.abs(dryRender[0][FRAMES / 2]) > 3 * attenuated);
	assertPcmChannelsEqual(dryRender.map(channel => channel.subarray(FRAMES)), beforeRender.map(channel => channel.subarray(FRAMES)), 'guide after detector removal');
	context.diagnostic(`${inspectedTracks} prior track records inspected to retire a shared selector`);
	assert.equal(inspectedTracks, 1 + opening.tracks.findIndex(track => track.id === oldSelectorTrack.id));
});
