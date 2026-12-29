/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { soundscaperFreezeRenderFingerprint } from '../src/soundscaper/editor-audio-track-freeze-currency.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

import {
	audioTrackFreezeRenderFingerprintV1,
} from '../src/common/editor/audio-track-freeze-v21.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

/**
 * What counts as "the document changed" while a freeze is running.
 *
 * A freeze runs for as long as the audio takes, and it asks after every awaited
 * step whether the document it started against still says the same thing. That
 * question used to be answered by object identity — but every command publishes
 * a new document, so clicking the timeline to move the selection aborted an
 * in-flight freeze and rolled the work back, though nothing the render reads had
 * moved. A long freeze could not survive an idle click.
 *
 * The fingerprint states the render's own inputs instead: clip ownership, the
 * clips, the media identity under them, the insert rack, the rack automation,
 * and the tempo map a musical lane resolves through. Live strip controls are
 * outside the freeze boundary, so a fader move is not a reason to discard a
 * render, and an edit to the material still is.
 */

const SHA_A = 'a'.repeat(64);

test('a selection or fader change leaves the render fingerprint alone', () => {
	const base = fingerprintInput();
	const first = audioTrackFreezeRenderFingerprintV1(base);

	// Live strip controls are outside the freeze boundary; the render is
	// explicitly pre-strip and mute/solo-blind.
	assert.equal(audioTrackFreezeRenderFingerprintV1({
		...base,
		track: { ...base.track, gain: 0.25, pan: 0.5, mute: true, solo: true },
	}), first);
});

test('an edit to what the render reads moves the fingerprint', () => {
	const base = fingerprintInput();
	const first = audioTrackFreezeRenderFingerprintV1(base);

	assert.notEqual(audioTrackFreezeRenderFingerprintV1({
		...base,
		clips: base.clips.map((clip) => ({ ...clip, gain: 0.5 })),
	}), first, 'a clip edit changes the render');
	assert.notEqual(audioTrackFreezeRenderFingerprintV1({
		...base,
		track: {
			...base.track,
			effects: [{ id: 'fx-a', type: 'limiter', enabled: true, params: { threshold: -6 } }],
		},
	}), first, 'a rack edit changes the render');
	assert.notEqual(audioTrackFreezeRenderFingerprintV1({
		...base,
		automationLanes: base.automationLanes.map((lane) => ({
			...lane,
			points: [{ id: 'lane-effect-start', position: 0, value: 0.9 }],
		})),
	}), first, 'rack automation changes the render');
	assert.notEqual(audioTrackFreezeRenderFingerprintV1({
		...base,
		sourceContentIdentities: [{ sourceId: 'source-a', contentSha256: 'b'.repeat(64) }],
	}), first, 'different media under the clip changes the render');
});

test('a musical rack lane binds the tempo map that resolves it', () => {
	const musical = {
		...fingerprintInput(),
		automationLanes: [{
			id: 'lane-effect',
			address: {
				kind: 'effect', strip: { kind: 'track', id: 'track-a' },
				effectId: 'fx-a', parameterId: 'threshold',
			},
			timebase: 'musical-beats',
			points: [{ id: 'lane-effect-start', position: { num: 0, den: 1 }, value: 0.5 }],
			segments: [],
		}],
		tempoMap: tempoMap(120),
	};
	assert.notEqual(
		audioTrackFreezeRenderFingerprintV1({ ...musical, tempoMap: tempoMap(140) }),
		audioTrackFreezeRenderFingerprintV1(musical),
	);
});

void test('the Freeze ticket indexes only source descriptors used by its track', () => {
	const source = createAudioSource({ id: 'voice-source', storageKey: 'voice-source-pcm', frameCount: 48,
		sampleRate: 48_000, channelCount: 1, contentSha256: 'ab'.repeat(32) });
	const clip = createAudioClip({ id: 'voice-clip', sourceId: source.id, durationFrames: 48 });
	const track = createAudioTrack({ id: 'voice', clipIds: [clip.id] });
	const project = createSoundscaperProject({
		id: 'freeze-fingerprint-large-source-catalog',
		sources: [source, ...createFixtureArray(128, (index) => createAudioSource({
			id: 'unused-project-source-' + String(index), frameCount: 48, sampleRate: 48_000, channelCount: 1,
		}))],
		tracks: [track], clips: [clip],
	});
	const unrelated = project.sources.at(-1)!;
	let unrelatedWrites = 0;
	const original = Map.prototype.set;
	Map.prototype.set = new Proxy(original, {
		apply(target, receiver, args) {
			if (args[0] === unrelated.id && args[1] === unrelated) unrelatedWrites += 1;
			return Reflect.apply(target, receiver, args);
		},
	});
	let fingerprint: string;
	try { fingerprint = soundscaperFreezeRenderFingerprint(project, track.id); }
	finally { Map.prototype.set = original; }
	assert.equal(unrelatedWrites, 0);
	assert.equal(soundscaperFreezeRenderFingerprint({ ...project, sources: project.sources.map(candidate =>
		candidate.id === unrelated.id ? { ...candidate, storageKey: 'different-unused-pcm' } : candidate) }, track.id), fingerprint);
	assert.notEqual(soundscaperFreezeRenderFingerprint({ ...project, sources: project.sources.map(candidate =>
		candidate.id === source.id ? { ...candidate, storageKey: 'different-voice-pcm' } : candidate) }, track.id), fingerprint);
});

function fingerprintInput() {
	return {
		sampleRate: 48_000,
		track: {
			type: 'audio', id: 'track-a', clipIds: ['clip-a'],
			gain: 1, pan: 0, mute: false, solo: false,
			effectsActive: true,
			effects: [{ id: 'fx-a', type: 'limiter', enabled: true, params: { threshold: -1 } }],
		},
		clips: [{
			id: 'clip-a', kind: 'audio', sourceId: 'source-a', timelineStartFrame: 0,
			sourceStartFrame: 0, sourceDurationFrames: 1_024, durationFrames: 1_024,
			gain: 1, fadeInFrames: 0, fadeOutFrames: 0, envelope: [], opaqueExtensions: {},
		}],
		sourceContentIdentities: [{ sourceId: 'source-a', contentSha256: SHA_A }],
		automationLanes: [{
			id: 'lane-effect',
			address: {
				kind: 'effect', strip: { kind: 'track', id: 'track-a' },
				effectId: 'fx-a', parameterId: 'threshold',
			},
			timebase: 'absolute-samples',
			points: [{ id: 'lane-effect-start', position: 0, value: 0.5 }],
			segments: [],
		}],
		tempoMap: null,
	};
}

function tempoMap(bpm: number) {
	return {
		mode: 'musical',
		events: [{ beat: { num: 0, den: 1 }, bpm: { num: bpm, den: 1 } }],
	};
}

test('a rack another strip keys cannot be frozen into a self-keyed render', async () => {
	// The freeze renders the track alone through a graph built for it, so an
	// authored sidechain into its rack is not there: the dynamics worklet keys
	// itself from its own input and a self-keyed limiter is what gets baked.
	const { createSoundscaperAudioFreezeActions } = await import(
		'../src/soundscaper/editor-audio-track-freeze-actions.ts'
	);
	const { applySoundscaperProjectCommand } = await import(
		'../src/soundscaper/editor-project-commands.ts'
	);

	const base = createSoundscaperProject({
		id: 'freeze-sidechain', title: 'Freeze sidechain', now: '2026-08-19T12:00:00.000Z',
		sources: [createAudioSource({ id: 'source', frameCount: 8, sampleRate: 48_000, channelCount: 1 })],
		clips: [createAudioClip({ id: 'clip', sourceId: 'source', durationFrames: 8 })],
		tracks: [
			createAudioTrack({
				id: 'voice', name: 'Voice', clipIds: ['clip'],
				effects: [{ id: 'voice-fx', type: 'limiter', enabled: true, params: {} }],
			}),
			createAudioTrack({ id: 'music', name: 'Music', clipIds: [] }),
		],
		sequences: [{ id: 'main-sequence', trackIds: ['voice', 'music'] }],
		primarySequenceId: 'main-sequence',
	});
	const keyed = applySoundscaperProjectCommand(base, {
		type: 'mixer-graph/set',
		expected: base.mixer,
		mixer: {
			...base.mixer,
			edges: [...base.mixer.edges, {
				id: 'sidechain:duck:voice:voice-fx', kind: 'sidechain',
				source: { kind: 'track', id: 'music' },
				destination: {
					kind: 'effect-sidechain', strip: { kind: 'track', id: 'voice' }, effectId: 'voice-fx',
				},
				position: 'post-fader', level: 1, enabled: true, channelMap: [],
			}],
		},
	} as never, { now: '2026-08-19T12:00:01.000Z' });

	let prepared = 0;
	const binding = createSoundscaperAudioFreezeActions(
		{
			store: {
				beginSourceWrite: () => { throw new Error('no render should start'); },
				discardSourceIfCurrent: async () => undefined,
			} as never,
			playback: {
				hashSourceContent: async () => SHA_A,
				admitVerifiedFreeze: () => undefined,
			} as never,
		},
		{ project: keyed, actions: { edit: { commit: () => keyed } } } as never,
		{ prepareProject: async () => { prepared += 1; } },
	);

	await assert.rejects(() => binding.actions.freeze('voice'), /sidechain/iu);
	// The track that is not keyed is unaffected.
	await assert.rejects(() => binding.actions.freeze('music'), /empty|clip|range/iu);
	assert.equal(prepared, 2, 'each freeze ticket follows exact live-state capture');
	await binding.dispose();
});
