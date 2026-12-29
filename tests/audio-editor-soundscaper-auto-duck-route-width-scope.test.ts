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
const FRAMES = 8_192;

void test('reopened clip edits index only Auto Duck detector routes and resolve widths only on retarget', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, store } = fixture;
	const programme = createAudioSource({ id: 'programme-pcm', frameCount: FRAMES, sampleRate: RATE, channelCount: 2 });
	const detector = createAudioSource({ id: 'detector-pcm', frameCount: FRAMES, sampleRate: RATE, channelCount: 2 });
	const quiet = createAudioSource({ id: 'quiet-pcm', frameCount: FRAMES, sampleRate: RATE, channelCount: 1 });
	const guide = createAudioSource({ id: 'guide-pcm', frameCount: FRAMES, sampleRate: RATE, channelCount: 1 });
	const programmeClip = createAudioClip({ id: 'programme-clip', title: 'Uncut take', sourceId: programme.id, durationFrames: FRAMES });
	const detectorClip = createAudioClip({ id: 'detector-clip', sourceId: detector.id, durationFrames: FRAMES });
	const quietClip = createAudioClip({ id: 'quiet-clip', sourceId: quiet.id, durationFrames: FRAMES });
	const guideClip = createAudioClip({ id: 'guide-clip', sourceId: guide.id, timelineStartFrame: FRAMES, durationFrames: FRAMES });
	const key = createAudioTrack({ id: 'key', clipIds: [detectorClip.id], mute: true });
	const alternate = createAudioTrack({ id: 'alternate', clipIds: [quietClip.id], mute: true });
	const duck = createEffect('audacity-auto-duck', { id: 'duck', context: { controlTrackId: key.id },
		params: { duckAmountDb: -12, thresholdDb: -24, maximumPause: 0, outerFadeDown: 0, outerFadeUp: 0 } });
	const voice = createAudioTrack({ id: 'voice', clipIds: [programmeClip.id], effectsActive: true, effects: [duck] });
	const guides = createFixtureArray(64, (index) => createAudioTrack({ id: `guide-track-${String(index)}`,
		clipIds: index === 0 ? [guideClip.id] : [], effectsActive: false, effects: [createEffect('gate', { id: duck.id })] }));
	const base = createSoundscaperProject({ id: 'auto-duck-route-widths', sampleRate: RATE,
		sources: [programme, detector, quiet, guide], clips: [programmeClip, detectorClip, quietClip, guideClip],
		tracks: [voice, key, alternate, ...guides] });
	const route: MixerEdgeV21 = { id: 'authored-detector', kind: 'sidechain', source: { kind: 'track', id: key.id },
		destination: { kind: 'effect-sidechain', strip: { kind: 'track', id: voice.id }, effectId: duck.id },
		position: 'pre-fader', level: 0.75, enabled: true, channelMap: [1, 0] };
	const guideRoutes: MixerEdgeV21[] = guides.map(({ id }) => ({ ...route, id: `detector-${id}`,
		destination: { kind: 'effect-sidechain', strip: { kind: 'track', id }, effectId: duck.id } }));
	const project = createSoundscaperProject({ ...base, mixer: { ...base.mixer, edges: [...base.mixer.edges, route, ...guideRoutes] },
		automationLanes: [{ id: 'detector-level', timebase: 'absolute-samples',
			address: { kind: 'edge', edgeId: route.id, parameterId: 'level' },
			points: [{ id: 'detector-opening', position: 0, value: 0.75 }], segments: [] }] });
	const programmePcm = [new Float32Array(FRAMES).fill(0.125), new Float32Array(FRAMES).fill(-0.0625)];
	const detectorPcm = [new Float32Array(FRAMES).fill(0.5), new Float32Array(FRAMES).fill(-0.5)];
	const quietPcm = [new Float32Array(FRAMES)];
	const guidePcm = [createFixtureSamples(FRAMES, (frame) => frame === 0 ? -0 : (frame % 23 - 9) / 64)];
	await fixture.open(project, new Map([[programme.id, programmePcm], [detector.id, detectorPcm], [quiet.id, quietPcm], [guide.id, guidePcm]]));
	const opening = clipboardProject(controller.project);
	const before = await fixture.render(FRAMES * 2);
	const attenuated = Math.abs(before[0]![FRAMES / 2]!);
	assert.ok(attenuated > 0.01 && attenuated < 0.04, 'the authored stereo key attenuates the programme');
	const audioTrackIds = new Set(base.tracks.map(({ id }) => id));
	const stringify = JSON.stringify;
	let guideDetectorKeys = 0;
	const keyObservation = context.mock.method(JSON, 'stringify', function (this: typeof JSON, ...args: Parameters<typeof stringify>) {
		const value: unknown = args[0];
		if (Array.isArray(value) && typeof value[0] === 'string' && value[0].startsWith('track:guide-track-')
			&& value[1] === duck.id && new Error().stack?.includes('at reconcileAutoDuckControlRoutes')) guideDetectorKeys++;
		return Reflect.apply(stringify, this, args) as ReturnType<typeof stringify>;
	});
	const get = Map.prototype.get;
	const widthReads: string[] = [];
	const observation = context.mock.method(Map.prototype, 'get', function (this: Map<unknown, unknown>, id: unknown) {
		const value: unknown = get.call(this, id);
		if (typeof id === 'string' && typeof value === 'number' && audioTrackIds.has(id)
			&& new Error().stack?.includes('at reconcileAutoDuckControlRoutes')) widthReads.push(id);
		return value;
	});
	let renameWidthReads: string[];
	let retargetWidthReads: string[];
	let guideRackCopies = 0;
	const filter = Array.prototype.filter;
	Array.prototype.filter = new Proxy(filter, {
		apply(target, receiver: unknown, args) {
			const first = Array.isArray(receiver) ? receiver[0] as { type?: string; id?: string } | undefined : undefined;
			if (first?.type === 'gate' && first.id === duck.id
				&& new Error().stack?.includes('at reconcileAutoDuckControlRoutes')) guideRackCopies++;
			return Reflect.apply(target, receiver, args) as unknown;
		},
	});
	try {
		await controller.actions.clip.update(programmeClip.id, { title: 'Dialogue pickup' });
		renameWidthReads = widthReads.splice(0);
		const renamed = clipboardProject(controller.project);
		assert.deepEqual(renamed.clips, opening.clips.map(clip => clip.id === programmeClip.id ? { ...clip, title: 'Dialogue pickup' } : clip));
		assert.deepEqual(renamed.mixer, opening.mixer);
		assert.deepEqual(renamed.automationLanes, opening.automationLanes);
		assertPcmChannelsEqual(await fixture.render(FRAMES * 2), before, 'identical programme and guide after rename');
		await controller.actions.effects.update('track', voice.id, duck.id, { context: { controlTrackId: alternate.id } });
		retargetWidthReads = widthReads.splice(0);
	} finally {
		Array.prototype.filter = filter;
		observation.mock.restore();
		keyObservation.mock.restore();
	}
	const retargeted = clipboardProject(controller.project);
	assert.deepEqual(retargeted.mixer.edges.find(edge => edge.id === route.id),
		{ ...route, source: { kind: 'track', id: alternate.id }, channelMap: [0, 0] });
	assert.deepEqual(retargeted.mixer.edges.filter(edge => edge.id.startsWith('detector-guide-track-')), guideRoutes);
	assert.deepEqual(retargeted.automationLanes, opening.automationLanes);
	const after = await fixture.render(FRAMES * 2);
	assert.ok(Math.abs(after[0]![FRAMES / 2]!) > 3 * attenuated, 'the silent mono key restores the programme');
	assertPcmChannelsEqual(after.map(channel => channel.subarray(FRAMES)), before.map(channel => channel.subarray(FRAMES)), 'independent guide after retarget');
	assertPcmChannelsEqual(await readCustodyPcm(store, guide), guidePcm, 'original signed-zero guide PCM');
	assert.equal(renameWidthReads.length, 0, 'unrelated rename should read no Auto Duck track widths');
	assert.deepEqual(retargetWidthReads.sort(), [alternate.id, voice.id].sort(), 'retarget resolves just its new source and destination');
	assert.equal(guideDetectorKeys, 0, 'unrelated gates can share an effect ID without entering the Auto Duck detector index');
	assert.equal(guideRackCopies, 0, 'detecting Auto Duck must not allocate a temporary list for unrelated racks');
});
