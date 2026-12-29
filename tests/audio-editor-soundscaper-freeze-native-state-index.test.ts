/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { computeAudioTrackFreezeDigestsV1, type AudioTrackFreezeV1 } from '../src/common/editor/audio-track-freeze-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { captureSoundscaperFreezeProject } from '../src/soundscaper/editor-audio-track-freeze-currency.ts';
import { soundscaperFreezeNativeStateDigest } from '../src/soundscaper/editor-audio-track-freeze-native-state.ts';
import { createSoundscaperAudioTrackFreezePlaybackService } from '../src/soundscaper/editor-audio-track-freeze-playback.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperPlaybackProjectService } from '../src/soundscaper/editor-project-playback.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

const STATE_DIGEST_KEY = 'soundscaper.audio-freeze.native-state-sha256-v1';
const INSERT_COUNT = 12;
const LIVE_CONTENT = 'a'.repeat(64);
const RENDERED_CONTENT = 'b'.repeat(64);
const VENDOR_STATE = 'c'.repeat(64);
const VENDOR_BINARY = 'd'.repeat(64);

void test('capturing one Freeze indexes only native state owned by its inserts', context => {
	const source = createAudioSource({ id: 'target-pcm', sampleRate: 48_000, frameCount: 48, channelCount: 1,
		contentSha256: LIVE_CONTENT });
	const clip = createAudioClip({ id: 'target-clip', sourceId: source.id, durationFrames: 48 });
	const states = createFixtureArray(64, (index) => ({
		instanceId: `freeze-host-${index}`, format: 'clap', stablePluginId: 'org.example.clap', binarySha256: VENDOR_BINARY,
		enabled: true, bypassed: false, continuity: 'live', latencySamples: 0,
		stateBody: { kind: 'native-plugin-state', bodyId: `native-plugin-state:${VENDOR_STATE}`, sha256: VENDOR_STATE, byteLength: 1 },
	}));
	const tracks = states.map(({ instanceId }, index) => createAudioTrack({ id: `freeze-track-${index}`,
		clipIds: index === states.length - 1 ? [clip.id] : [],
		effects: [{ id: `freeze-insert-${index}`, type: 'native-plugin', enabled: true, bypassed: false,
			params: { instanceId, latencyFrames: 0 }, context: { format: 'clap', stablePluginId: 'org.example.clap', binarySha256: VENDOR_BINARY } }],
	}));
	const project = createSoundscaperProject({ id: 'freeze-one-owner', sources: [source], clips: [clip], tracks, nativePluginStates: states });
	const { id } = tracks.at(-1)!;
	const set = Map.prototype.set;
	let nativeInsertions = 0;
	const measured = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
		if (typeof key === 'string' && key.startsWith('freeze-host-')) ++nativeInsertions;
		return set.call(this, key, value);
	});
	let before: string;
	try { before = captureSoundscaperFreezeProject({ project }, project, id).fingerprint; } finally { measured.mock.restore(); }
	assert.equal(nativeInsertions, 1);
	for (const index of [0, states.length - 1]) {
		const changed = createSoundscaperProject({ ...project, nativePluginStates: states.map((state, candidate) => candidate !== index
			? state : { ...state, stateBody: { ...state.stateBody, bodyId: `native-plugin-state:${'e'.repeat(64)}`, sha256: 'e'.repeat(64) } }) });
		const current = captureSoundscaperFreezeProject({ project: changed }, changed, id);
		assert.equal(current.fingerprint === before, index === 0);
	}
});

void test('verified playback indexes native state once across frozen tracks', context => {
	const source = createAudioSource({ id: 'native-freeze-original', sampleRate: 48_000, frameCount: 128,
		channelCount: 1, contentSha256: LIVE_CONTENT });
	const sourceContentIdentities = [{ sourceId: source.id, contentSha256: LIVE_CONTENT }];
	const nativePluginStates = createFixtureArray(INSERT_COUNT, (index) => ({
		instanceId: `native-voice-${String(index)}`, format: 'clap', stablePluginId: 'org.example.clap',
		binarySha256: VENDOR_BINARY, enabled: true, bypassed: false, continuity: 'live', latencySamples: 0,
		stateBody: { kind: 'native-plugin-state', bodyId: `native-plugin-state:${VENDOR_STATE}`,
			sha256: VENDOR_STATE, byteLength: 1 },
	}));
	const entries = nativePluginStates.map(({ instanceId }, index) => {
		const clip = createAudioClip({ id: `native-clip-${String(index)}`, sourceId: source.id, durationFrames: 128 });
		const derivedSource = createAudioSource({ id: `native-render-${String(index)}`, sampleRate: 48_000, frameCount: 128,
			channelCount: 1, contentSha256: RENDERED_CONTENT });
		const track = createAudioTrack({ id: `frozen-voice-${String(index)}`, clipIds: [clip.id], effects: [{
			id: `effect-${String(index)}`, type: 'native-plugin', enabled: true, bypassed: false,
			params: { instanceId, latencyFrames: 0 },
			context: { format: 'clap', stablePluginId: 'org.example.clap', binarySha256: VENDOR_BINARY },
		}] });
		const digests = computeAudioTrackFreezeDigestsV1({ sampleRate: 48_000, renderStartFrame: 0, renderFrameCount: 128,
			track, clips: [clip], sourceContentIdentities, automationLanes: [], tempoMap: null });
		const freeze: AudioTrackFreezeV1 = { ...digests, schemaVersion: 1, derivedSourceId: derivedSource.id,
			renderStartFrame: 0, renderFrameCount: 128, capturePosition: 'post-insert-pre-strip' };
		const digest = soundscaperFreezeNativeStateDigest({ nativePluginStates }, track);
		assert.ok(digest);
		return {
			clip, freeze, derivedSource,
			track: createAudioTrack({ ...track, audioFreeze: freeze, opaqueExtensions: { [STATE_DIGEST_KEY]: digest } }),
		};
	});
	const project = createSoundscaperProject({ id: 'frozen-native-voices',
		sources: [source, ...entries.map(entry => entry.derivedSource)],
		tracks: entries.map(entry => entry.track), clips: entries.map(entry => entry.clip), nativePluginStates,
	});
	const store = createSoundscaperEphemeralProjectStore();
	const playback = createSoundscaperAudioTrackFreezePlaybackService(createSoundscaperPlaybackProjectService(), store);
	context.after(async () => { playback.dispose(); await store.close(); });
	let stateMapReads = 0;
	let stateIdReads = 0;
	const observedStates = project.nativePluginStates.map((state, index) => index === INSERT_COUNT - 1
		? new Proxy(state, {
			get(target, key, receiver) {
				if (key === 'instanceId') stateIdReads += 1;
				return Reflect.get(target, key, receiver);
			},
		}) : state);
	const observed = { ...project, nativePluginStates: new Proxy(observedStates, {
		get(target, key, receiver) {
			if (key === 'map') stateMapReads += 1;
			return Reflect.get(target, key, receiver);
		},
	}) };
	assert.deepEqual(playback.projectForPlayback(observed).requiredAudioSourceIds, []);
	const controlMapReads = stateMapReads;
	const controlIdReads = stateIdReads;
	for (const { track, freeze, derivedSource } of entries) {
		playback.admitVerifiedFreeze({ project, trackId: track.id, freeze, derivedSource, sourceContentIdentities });
	}
	stateMapReads = 0;
	stateIdReads = 0;
	const expectedRenders = entries.map(entry => entry.derivedSource.id);
	assert.deepEqual(playback.projectForPlayback(observed).requiredAudioSourceIds, expectedRenders);
	assert.ok(stateMapReads - controlMapReads <= 1,
		`native state rows were mapped ${String(stateMapReads - controlMapReads)} times`);
	assert.ok(stateIdReads - controlIdReads <= 1,
		`the last native state ID was reread ${String(stateIdReads - controlIdReads)} times`);

	const firstTrack = entries[0]!.track;
	const firstState = project.nativePluginStates[0]!;
	const updatedDigest = 'e'.repeat(64);
	const replacement = { ...firstState,
		stateBody: { ...firstState.stateBody, sha256: updatedDigest, bodyId: `native-plugin-state:${updatedDigest}` } };
	const changedStates = [replacement, ...project.nativePluginStates.slice(1)];
	const modernEdit = createSoundscaperProject({ ...project, nativePluginStates: changedStates });
	assert.deepEqual(playback.projectForPlayback(modernEdit).requiredAudioSourceIds, expectedRenders.slice(1));

	const legacy = createSoundscaperProject({ ...project, tracks: project.tracks.map(track => track.id === firstTrack.id
		? { ...track, opaqueExtensions: {} } : track) });
	const flatMap = Array.prototype.flatMap;
	let boundRackVisits = 0;
	Array.prototype.flatMap = new Proxy(flatMap, {
		apply(target, owner: unknown, args: unknown[]) {
			const first: unknown = Array.isArray(owner) ? owner[0] : null;
			if (first && typeof first === 'object' && 'id' in first && typeof first.id === 'string'
				&& /^effect-[1-9]\d*$/u.test(first.id) && new Error().stack?.includes('at preserveLegacySoundscaperFreezeNativeState')) {
				boundRackVisits++;
			}
			return Reflect.apply(target, owner, args) as unknown;
		},
	});
	let legacyEdit: typeof legacy;
	try { legacyEdit = applySoundscaperProjectCommand(legacy, { type: 'native-plugin-state/upsert', state: replacement }); }
	finally { Array.prototype.flatMap = flatMap; }
	assert.deepEqual(legacyEdit.nativePluginStates, changedStates);
	assert.deepEqual(legacyEdit.tracks.slice(1), legacy.tracks.slice(1));
	assert.deepEqual(playback.projectForPlayback(legacyEdit).requiredAudioSourceIds, expectedRenders.slice(1));
	const legacyUndo = createSoundscaperProject({ ...legacyEdit, nativePluginStates: project.nativePluginStates });
	assert.deepEqual(playback.projectForPlayback(legacyUndo).requiredAudioSourceIds, expectedRenders);
	assert.equal(boundRackVisits, 0, 'a current exact receipt needs no legacy rack check');
});
