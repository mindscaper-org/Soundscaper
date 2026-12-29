/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { audioTrackFreezeRenderFingerprintV1, normalizeAudioTrackFreezeV1 } from '../src/common/editor/audio-track-freeze-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperAudioFreezeActions } from '../src/soundscaper/editor-audio-track-freeze-actions.ts';
import { soundscaperFreezeRenderFingerprint } from '../src/soundscaper/editor-audio-track-freeze-currency.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject, validateSoundscaperProject, type SoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody, independentlyHashPcm } from './helpers/audio-render-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

void test('Freeze authority after reopening Scape skips copying the unrelated rack automation points', async context => {
	const sender = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await sender.close(); });
	const { archive, store, playback, native } = await audioRenderCustody(context);
	const sampleRate = 48_000;
	const samples = createFixtureSamples(128, (position) => position === 0 ? -0 : (position % 9 - 4) / 8);
	const contentSha256 = independentlyHashPcm([samples]);
	const source = createAudioSource({ id: 'voice-source', sampleRate, frameCount: samples.length, channelCount: 1, contentSha256 });
	const writer = await sender.beginSourceWrite(source.storageKey, source);
	await writer.write([samples]);
	await writer.commit();
	const voice = createAudioClip({ id: 'voice-clip', sourceId: source.id, durationFrames: samples.length, timelineStartFrame: 512 });
	const guide = createAudioClip({ id: 'guide-clip', sourceId: source.id, durationFrames: samples.length, timelineStartFrame: 768 });
	const guideIds = createFixtureArray(32, (index) => `guide-${String(index)}`);
	const highpass = { id: 'guide-filter', type: 'highpass', enabled: true, params: { frequency: 1_000, q: 1 } };
	const authored = createSoundscaperProject({ id: 'freeze-currency-automation', sampleRate, sources: [source], clips: [voice, guide],
		tracks: [createAudioTrack({ id: 'voice', clipIds: [voice.id] }), ...guideIds.map((id, index) => createAudioTrack({
			id, clipIds: index === 0 ? [guide.id] : [], effects: [highpass],
		}))], automationLanes: guideIds.map(id => ({ id: `${id}-frequency`, timebase: 'absolute-samples',
			address: { kind: 'effect', strip: { kind: 'track', id }, effectId: highpass.id, parameterId: 'frequency' },
			points: createFixtureArray(128, (position) => ({ id: `step-${String(position)}`, position, value: 1_000 + position })),
			segments: createFixtureArray(127, () => ({ kind: 'hold' })),
		})),
	});
	const saved = await archive.exportScapeProject(authored, sender);
	assert.ok(saved.blob);
	await archive.importScapeProject(saved.blob, store);
	const reopened: unknown = await store.loadProject(authored.id);
	assert.ok(validateSoundscaperProject(reopened));
	assert.deepEqual(reopened.automationLanes, authored.automationLanes);
	const firstGuide = reopened.tracks[1];
	const activeGuideLane = reopened.automationLanes[0];
	assert.ok(firstGuide && activeGuideLane);
	const ownedGuideClip = reopened.clips.find(({ id }) => id === guide.id);
	assert.ok(ownedGuideClip);
	const reference = audioTrackFreezeRenderFingerprintV1({ sampleRate, track: firstGuide, clips: [ownedGuideClip],
		sourceContentIdentities: [{ sourceId: source.id, contentSha256 }], automationLanes: reopened.automationLanes, tempoMap: reopened.tempoMap });
	const guideFingerprint = soundscaperFreezeRenderFingerprint(reopened, firstGuide.id);
	const fingerprintFields: unknown = JSON.parse(guideFingerprint);
	assert.ok(Array.isArray(fingerprintFields));
	assert.equal(fingerprintFields[0], reference);
	const replacePoint = (index: number) => ({ ...reopened, automationLanes: reopened.automationLanes.map((lane, position) => position === index
		? { ...lane, points: lane.points.map((point, slot) => slot === 0 ? { ...point, value: 1_200 } : point) } : lane) });
	assert.equal(soundscaperFreezeRenderFingerprint(replacePoint(1), firstGuide.id), guideFingerprint);
	assert.notEqual(soundscaperFreezeRenderFingerprint(replacePoint(0), firstGuide.id), guideFingerprint);
	assert.throws(() => soundscaperFreezeRenderFingerprint({ ...reopened,
		automationLanes: [{ ...activeGuideLane, segments: [] }, ...reopened.automationLanes.slice(1)],
	}, 'voice'), /segment/iu, 'even unrelated unadmitted automation keeps its integrity check');

	let current: SoundscaperProject = reopened;
	const binding = createSoundscaperAudioFreezeActions({ store, playback }, {
		get project() { return current; },
		actions: { edit: { commit(command) { current = applySoundscaperProjectCommand(current, command); return current; } } },
	}, { createId: kind => `scoped-${kind}`, createRenderEngine: native.createEngine });
	const unrelated = new Set<object>(reopened.automationLanes);
	const descriptor = Object.getOwnPropertyDescriptor;
	const stackTraceLimit = Error.stackTraceLimit;
	Error.stackTraceLimit = 40;
	let unrelatedPointReads = 0;
	const observed = context.mock.method(Object, 'getOwnPropertyDescriptor', (target: object, key: PropertyKey) => {
		if (key === 'points' && unrelated.has(target) && new Error().stack?.includes('editor-audio-track-freeze-currency.ts')) unrelatedPointReads += 1;
		return descriptor(target, key);
	});
	try {
		await binding.actions.freeze('voice');
		assert.equal(binding.actions.getStatus('voice'), 'fresh');
	} finally {
		observed.mock.restore();
		Error.stackTraceLimit = stackTraceLimit;
		await binding.dispose();
	}
	const frozen = current.tracks[0];
	assert.ok(frozen?.type === 'audio' && frozen.audioFreeze);
	const freeze = normalizeAudioTrackFreezeV1(frozen.audioFreeze);
	assert.deepEqual([freeze.renderStartFrame, freeze.renderFrameCount], [512, samples.length]);
	const render = current.sources.find(({ id }) => id === freeze.derivedSourceId);
	assert.ok(render?.kind === 'audio');
	assertPcmChannelsEqual(await readCustodyPcm(store, render), [samples], 'the rendered dry Freeze');
	assertPcmChannelsEqual(await readCustodyPcm(store, source), [samples], 'the untouched signed-zero source');
	assert.deepEqual(current.automationLanes, reopened.automationLanes);
	assert.equal(unrelatedPointReads, 0, 'Freeze ticket creation must not re-read unrelated point lists');
});
