/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createEffect } from '../src/common/editor/effects.js';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { readTrackPlaylists } from '../src/common/editor/track-playlist-records.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const RATE = 48_000;
const FRAMES = 8_192;
const GUIDE_FRAMES = 256;

void test('Duplicate current playlist preserves the reopened mix without rescanning live rack topology', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, store } = fixture;
	const programme = createAudioSource({ id: 'programme-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 1 });
	const detector = createAudioSource({ id: 'detector-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 1 });
	const guide = createAudioSource({ id: 'guide-pcm', sampleRate: RATE, frameCount: GUIDE_FRAMES, channelCount: 1 });
	const scene = createAudioClip({ id: 'scene', title: 'Uncut take', sourceId: programme.id, durationFrames: FRAMES,
		effects: [createEffect('audacity-auto-duck', { id: 'scene-duck', context: { controlTrackId: 'key' },
			params: { duckAmountDb: -12, thresholdDb: -24, maximumPause: 0, outerFadeDown: 0, outerFadeUp: 0 } })] });
	const keyClip = createAudioClip({ id: 'detector', sourceId: detector.id, durationFrames: FRAMES });
	const guides = createFixtureArray(64, (index) => {
		const id = `guide-${String(index)}`;
		const clip = createAudioClip({ id: `${id}-clip`, sourceId: guide.id, timelineStartFrame: FRAMES + index * GUIDE_FRAMES,
			durationFrames: GUIDE_FRAMES });
		return { clip, track: createAudioTrack({ id, clipIds: [clip.id] }) };
	});
	const voice = createAudioTrack({ id: 'voice', clipIds: [scene.id], effects: [createEffect('compressor', { id: 'voice-compressor' })] });
	const key = createAudioTrack({ id: 'key', clipIds: [keyClip.id], gain: 0 });
	const project = createSoundscaperProject({ id: 'playlist-duplicate-live-topology', sampleRate: RATE,
		sources: [programme, detector, guide], clips: [scene, keyClip, ...guides.map(({ clip }) => clip)],
		tracks: [voice, key, ...guides.map(({ track }) => track)] });
	const programmePcm = [new Float32Array(FRAMES).fill(0.125)];
	const detectorPcm = [new Float32Array(FRAMES).fill(0.5)];
	const guidePcm = [createFixtureSamples(GUIDE_FRAMES, (frame) => frame === 0 ? -0 : (frame % 23 - 9) / 64)];
	await fixture.open(project, new Map([[programme.id, programmePcm], [detector.id, detectorPcm], [guide.id, guidePcm]]));
	const opening = clipboardProject(controller.project);
	const render = await fixture.render(FRAMES * 2);
	assert.ok(Math.abs(render[0]![FRAMES / 2]!) > 0.001, 'the programme has real rendered PCM');
	const guideIds = new Set(guides.flatMap(({ clip, track }) => [clip.id, track.id]));
	const set = Map.prototype.set;
	const counts = { detectors: 0, widths: 0 };
	const observation = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, id: unknown, value: unknown) {
		if (typeof id === 'string' && guideIds.has(id)) {
			const stack = new Error().stack;
			if (stack?.includes('at controlGraph')) counts.detectors++;
			if (stack?.includes('at activeRackWidthViolations') && stack.includes('at resolveTerminalChannelWidths')) counts.widths++;
		}
		return Reflect.apply(set, this, [id, value]) as Map<unknown, unknown>;
	});
	try {
		const activeId = await controller.actions.trackPlaylists.create(voice.id, 'Working edit', 'duplicate', 'Original');
		const duplicateCounts = { ...counts };
		const edited = clipboardProject(controller.project);
		const original = readTrackPlaylists(edited).find(collection => collection.trackId === voice.id)?.playlists[0];
		assert.ok(original);
		assert.deepEqual(original.state?.clips, [scene]);
		assert.equal(readTrackPlaylists(edited)[0]?.activeId, activeId);
		assert.deepEqual(edited.clips, opening.clips);
		assert.deepEqual(edited.mixer, opening.mixer);
		assertPcmChannelsEqual(await fixture.render(FRAMES * 2), render, 'identical programme immediately after Duplicate');
		await controller.actions.edit.undo();
		assert.deepEqual(readTrackPlaylists(controller.project), []);
		await controller.actions.edit.redo();
		assert.deepEqual(readTrackPlaylists(controller.project), readTrackPlaylists(edited));
		await controller.actions.clip.move(scene.id, voice.id, FRAMES, { exactFrame: true });
		assert.equal(clipboardProject(controller.project).clips.find(clip => clip.id === scene.id)?.timelineStartFrame, FRAMES);
		const beforeRecall = { ...counts };
		await controller.actions.trackPlaylists.activate(voice.id, original.id);
		const recallCounts = { detectors: counts.detectors - beforeRecall.detectors, widths: counts.widths - beforeRecall.widths };
		assert.deepEqual(clipboardProject(controller.project).clips.find(clip => clip.id === scene.id), scene);
		assertPcmChannelsEqual(await fixture.render(FRAMES * 2), render, 'identical programme and guides after actual recall');
		assertPcmChannelsEqual(await readCustodyPcm(store, programme), programmePcm, 'original programme bytes');
		assertPcmChannelsEqual(await readCustodyPcm(store, guide), guidePcm, 'original signed-zero guide bytes');
		await controller.actions.track.update(voice.id, { locked: true });
		await assert.rejects(controller.actions.trackPlaylists.create(voice.id, 'Locked', 'duplicate', 'Original'), /playlist track is locked/iu);
		assert.deepEqual(duplicateCounts, { detectors: 0, widths: 0 });
		// Activation compares two detector graphs and indexes both guide clips and tracks for width admission.
		assert.deepEqual(recallCounts, { detectors: guides.length * 2, widths: guides.length * 4 });
	} finally { observation.mock.restore(); }
});
