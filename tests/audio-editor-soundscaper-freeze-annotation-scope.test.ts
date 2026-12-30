/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeAudioTrackFreezeV1 } from '../src/common/editor/audio-track-freeze-v21.ts';
import {
	createAudioClip, createAudioSource, createAudioTrack, createLabelTrack,
} from '../src/common/editor/project-media-factory.ts';
import { resolveRuntimeProjectProjection } from '../src/common/editor/runtime-clip-projection.ts';
import { createSoundscaperAudioFreezeActions } from '../src/soundscaper/editor-audio-track-freeze-actions.ts';
import { renderFreezeBody } from '../src/soundscaper/editor-audio-track-freeze-render.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';
import { isObjectValue } from '../src/common/foundation/object-value.ts';

const SAMPLE_RATE = 48_000;
const START_FRAME = 360;
const FRAME_COUNT = 64;

void test('reopened Track Freeze avoids projecting musical labels and cues outside its capture', async context => {
	const { controller, store, playback, native, open } = await audioRenderCustody(context);
	const recording = createAudioSource({ id: 'recording', frameCount: FRAME_COUNT, sampleRate: SAMPLE_RATE, channelCount: 1 });
	const guide = createAudioSource({ id: 'guide-recording', frameCount: FRAME_COUNT, sampleRate: SAMPLE_RATE, channelCount: 1 });
	const positionBeat = { num: 1, den: 100 };
	const voice = createAudioClip({ id: 'voice-line', anchor: 'musical', musicalStartBeat: positionBeat,
		sourceId: recording.id, durationFrames: FRAME_COUNT });
	const guideClip = createAudioClip({ id: 'guide-clip', sourceId: guide.id, timelineStartFrame: 512, durationFrames: FRAME_COUNT });
	const labels = createLabelTrack({ id: 'editorial-labels', labels: createFixtureArray(64, (index) => ({
		id: `label-${index}`, title: `Label ${index}`, anchor: 'musical',
		startBeat: index + 1, endBeat: index + 2,
	})) });
	const voiceTrack = createAudioTrack({ id: 'voice', clipIds: [voice.id] });
	const guideTrack = createAudioTrack({ id: 'guide', clipIds: [guideClip.id] });
	const tracks = [labels, voiceTrack, guideTrack];
	const sequenceId = 'programme';
	const project = createSoundscaperProject({
		id: 'freeze-musical-cues', sampleRate: SAMPLE_RATE, sources: [recording, guide], clips: [voice, guideClip], tracks,
		primarySequenceId: sequenceId, sequences: [{ id: sequenceId, trackIds: tracks.map(({ id }) => id) }],
		tempoMap: { mode: 'musical', events: [
			{ id: 'beat-zero', beat: { num: 0, den: 1 }, bpm: 120 },
			{ id: 'tempo-change', beat: { num: 1, den: 200 }, bpm: 60 },
		] },
		timelineAnnotations: createFixtureArray(96, (index) => ({
			id: `cue-${index}`, sequenceId, kind: 'marker', anchor: 'musical',
			positionBeat: index === 0 ? positionBeat : index, name: `Cue ${index}`, color: 'auto',
			batchId: null, opaqueExtensions: {},
		})),
	});
	const pcm = createFixtureSamples(FRAME_COUNT, (index) => (index % 9 - 4) / 16);
	const guidePcm = createFixtureSamples(FRAME_COUNT, (index) => index === 0 ? -0 : (index % 13 - 6) / 32);
	await open(project, new Map([[recording.id, [pcm]], [guide.id, [guidePcm]]]));
	const original = clipboardProject(controller.project);
	const reference = await renderFreezeBody(store, controller, native.createEngine, {
		project: { ...original, tracks: [voiceTrack, guideTrack], timelineAnnotations: [] },
		trackId: voiceTrack.id, sampleRate: SAMPLE_RATE, renderStartFrame: START_FRAME, renderFrameCount: FRAME_COUNT,
	});
	assert.ok(reference.body.channels[0]?.some(sample => Math.abs(sample) > 0.1));

	const freeze = createSoundscaperAudioFreezeActions({ store, playback }, controller, {
		createRenderEngine: native.createEngine,
		prepareTimePitchCaches: (snapshot, signal) => controller.prepareCommittedTimePitchCaches(snapshot, signal),
	});
	let labelProjections = 0;
	let cueProjections = 0;
	let currencyCaptures = 0;
	const freezeObject = Object.freeze;
	const measuredCurrency = context.mock.method(Object, 'freeze', (value: unknown) => {
		if (isObjectValue(value) && 'trackId' in value && value.trackId === voiceTrack.id
			&& 'fingerprint' in value && new Error().stack?.includes('at captureSoundscaperFreezeProject')) currencyCaptures++;
		return freezeObject(value);
	});
	const map = Array.prototype.map;
	Array.prototype.map = new Proxy(map, {
		apply(target, receiver: unknown, args) {
			if (Array.isArray(receiver)) {
				const first: unknown = receiver[0];
				if (first && typeof first === 'object' && 'id' in first && (first.id === 'label-0' || first.id === 'cue-0')) {
					const stack = new Error().stack ?? '';
					if (stack.includes('at freezeTimelineProjection')) {
						if (stack.includes('at resolveRuntimeTrackProjection')) labelProjections += receiver.length;
						if (stack.includes('at resolveRuntimeTimelineAnnotationsInDocumentOrder')) cueProjections += receiver.length;
					}
				}
			}
			return Reflect.apply(target, receiver, args) as unknown;
		},
	});
	try { await freeze.actions.freeze(voiceTrack.id); }
	finally { Array.prototype.map = map; measuredCurrency.mock.restore(); await freeze.dispose(); }

	const frozen = clipboardProject(controller.project);
	assert.deepEqual(frozen.clips, original.clips);
	assert.deepEqual(frozen.timelineAnnotations, original.timelineAnnotations);
	assert.deepEqual(frozen.tracks.filter(({ id }) => id !== voiceTrack.id),
		original.tracks.filter(({ id }) => id !== voiceTrack.id));
	const view = resolveRuntimeProjectProjection(frozen);
	assert.equal(view.timelineAnnotations?.[0]?.timelineStartFrame, START_FRAME);
	const labelTrack = view.tracks.find(({ id }) => id === labels.id);
	assert.ok(labelTrack?.type === 'label');
	assert.equal(labelTrack.labels[0]?.startFrame, 47_880);
	const owner = frozen.tracks.find(({ id }) => id === voiceTrack.id);
	assert.ok(owner?.type === 'audio');
	const relationship = normalizeAudioTrackFreezeV1(owner.audioFreeze);
	assert.deepEqual([relationship.renderStartFrame, relationship.renderFrameCount], [START_FRAME, FRAME_COUNT]);
	const derived = frozen.sources.find(({ id }) => id === relationship.derivedSourceId);
	assert.ok(derived?.kind === 'audio');
	assertPcmChannelsEqual(await readCustodyPcm(store, derived), reference.body.channels, 'exact musical Track Freeze capture');
	assertPcmChannelsEqual(await readCustodyPcm(store, recording), [pcm], 'unchanged source');
	assertPcmChannelsEqual(await readCustodyPcm(store, guide), [guidePcm], 'unchanged signed-zero guide source');
	context.diagnostic(`Timeline metadata projected inside Track Freeze: ${labelProjections} labels, ${cueProjections} cues`);
	assert.deepEqual([labelProjections, cueProjections], [0, 0]);
	assert.equal(currencyCaptures, 1, 'one Freeze operation captures one input fingerprint and project generation');
});
