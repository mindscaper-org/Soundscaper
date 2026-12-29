/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeAudioTrackFreezeV1 } from '../src/common/editor/audio-track-freeze-v21.ts';
import { createEffect } from '../src/common/editor/effects.js';
import type { MixerEdgeV21 } from '../src/common/editor/mixer-graph-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperAudioFreezeActions } from '../src/soundscaper/editor-audio-track-freeze-actions.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const FRAMES = 256;
const RATE = 48_000;

void test('multi-track Freeze playback checks a shared effect ID against each sidechain owner once', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, store, playback, native } = fixture;
	const source = createAudioSource({ id: 'dialogue-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 2 });
	const effectId = 'common-rack-id';
	const voices = createFixtureArray(4, (index) => {
		const clip = createAudioClip({ id: `dialogue-${String(index)}`, sourceId: source.id, durationFrames: FRAMES, timelineStartFrame: FRAMES * index });
		const track = createAudioTrack({ id: `voice-${String(index)}`, clipIds: [clip.id], effectsActive: true,
			effects: [createEffect('gate', { id: effectId, params: { threshold: -45, attack: 0, hold: 0.02, release: 0.01 } })] });
		return { clip, track };
	});
	const guides = createFixtureArray(32, (index) => createAudioTrack({ id: `keyed-guide-${String(index)}`,
		effects: [createEffect('gate', { id: effectId })] }));
	const key = createAudioTrack({ id: 'key' });
	const base = createSoundscaperProject({ id: 'frozen-sidechain-owner-index', sampleRate: RATE, sources: [source],
		clips: voices.map(({ clip }) => clip), tracks: [...voices.map(({ track }) => track), key, ...guides] });
	const sidechains: MixerEdgeV21[] = guides.map(({ id }) => ({
		id: `${id}-sidechain`, kind: 'sidechain', source: { kind: 'track', id: key.id },
		destination: { kind: 'effect-sidechain', strip: { kind: 'track', id }, effectId },
		position: 'pre-fader', level: 1, enabled: true, channelMap: [0, 1],
	}));
	const project = createSoundscaperProject({ ...base, mixer: { ...base.mixer, edges: [...base.mixer.edges, ...sidechains] } });
	const pcm = [1, -0.5].map(level => createFixtureSamples(FRAMES, (index) => index === 0 ? -0 : level * (index % 9 + 1) / 32));
	await fixture.open(project, new Map([[source.id, pcm]]));
	const binding = createSoundscaperAudioFreezeActions({ store, playback }, controller, { createRenderEngine: native.createEngine,
		prepareTimePitchCaches: (snapshot, signal) => controller.prepareCommittedTimePitchCaches(snapshot, signal) });
	try {
		for (const { track } of voices) await binding.actions.freeze(track.id);
	} finally { await binding.dispose(); }
	const frozen = clipboardProject(controller.project);
	const media = voices.map(({ track }) => {
		const saved = frozen.tracks.find(({ id }) => id === track.id);
		assert.ok(saved?.type === 'audio');
		return normalizeAudioTrackFreezeV1(saved.audioFreeze).derivedSourceId;
	});
	const getPrototypeOf = Object.getPrototypeOf;
	let inspectedOwners = 0;
	const observe = context.mock.method(Object, 'getPrototypeOf', (value: unknown) => {
		if (value && typeof value === 'object' && 'kind' in value && value.kind === 'track' && 'id' in value
			&& typeof value.id === 'string' && value.id.startsWith('keyed-guide-')) {
			const stack = new Error().stack;
			if (stack?.includes('at belongsToTrack') || stack?.includes('at indexMixerSidechains')) inspectedOwners++;
		}
		return getPrototypeOf(value);
	});
	try {
		for (const plan of [playback.projectForPlayback(frozen), playback.projectForAudioRenderedFallbackDelivery(frozen),
			playback.projectForVideoRenderedFallbackDelivery(frozen)]) {
			assert.deepEqual(plan.requiredAudioSourceIds, media);
			assert.deepEqual(plan.project.mixer.edges.filter(edge => edge.kind === 'sidechain'), sidechains);
			assert.deepEqual(plan.project.clips.map(({ sourceId }) => sourceId), media);
		}
	} finally { observe.mock.restore(); }
	assertPcmChannelsEqual(await readCustodyPcm(store, source), pcm, 'original signed-zero source');
	const blocked = createSoundscaperProject({ ...frozen, mixer: { ...frozen.mixer, edges: [...frozen.mixer.edges, {
		...sidechains[0]!, id: 'new-dialogue-key',
		destination: { kind: 'effect-sidechain', strip: { kind: 'track', id: voices[0]!.track.id }, effectId },
	}] } });
	assert.deepEqual(playback.projectForPlayback(blocked).requiredAudioSourceIds, media.slice(1));
	assert.equal(inspectedOwners, 3 * guides.length, 'each plan should index the shared effect ID by its actual track owner');
});
