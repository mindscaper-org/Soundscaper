/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { SoundscaperNativePluginStateStore } from '../desktop/soundscaper-native-plugin-state-store.ts';
import { initializeSoundscaperDesktopProjectLibraryDatabase } from '../desktop/soundscaper-project-library-database.ts';
import type { PlaybackProjectProjection } from '../src/common/editor/controller/source/playback-project-service.ts';
import type { MixerEdgeV21, MixerStripV21 } from '../src/common/editor/mixer-graph-v21.ts';
import { projectForRuntimeConsumers } from '../src/common/editor/project-current-runtime.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { soundscaperNativePluginRequirementId } from '../src/soundscaper/editor-native-plugin-playback.ts';
import { createSoundscaperPlaybackProjectService } from '../src/soundscaper/editor-project-playback.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import type { SoundscaperProject } from '../src/soundscaper/editor-project-validation.ts';
import { createSoundscaperScapeNativeRuntime, type SoundscaperScapeNativeStore } from '../src/soundscaper/editor-scape-native.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { createNodeWebAudioEngineFactory } from './helpers/node-web-audio-engine.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const RATE = 48_000;
const FRAMES = 256;

for (const scope of ['track', 'send'] as const) {
	void test(`reopened native ${scope} bypass copies only affected mixer collections in playback and delivery`, async context => {
		const sender = openStore(context);
		const recipient = openStore(context);
		const bytes = Uint8Array.of(0, 0x7f, 0x80, 0xff);
		const body = sender.bodies.put(bytes);
		const state = { instanceId: `${scope}-unavailable-mixer-fixture`, format: 'clap' as const, stablePluginId: 'fixture.mixer',
			binarySha256: 'a1'.repeat(32), stateBody: body, enabled: true, bypassed: false, continuity: 'live' as const, latencySamples: 128 };
		const insert = { id: 'opaque-insert', type: 'native-plugin', enabled: true, bypassed: false,
			params: { instanceId: state.instanceId, latencyFrames: state.latencySamples },
			context: { format: state.format, stablePluginId: state.stablePluginId, binarySha256: state.binarySha256 } };
		const voice = createAudioSource({ id: 'mixer-voice', sampleRate: RATE, frameCount: FRAMES, channelCount: 2 });
		const guide = createAudioSource({ id: 'mixer-guide', sampleRate: RATE, frameCount: FRAMES, channelCount: 2 });
		const speech = createAudioClip({ id: 'speech', sourceId: voice.id, durationFrames: FRAMES });
		const reference = createAudioClip({ id: 'guide', sourceId: guide.id, timelineStartFrame: FRAMES, durationFrames: FRAMES });
		const programme = createAudioTrack({ id: 'programme', clipIds: [speech.id], effects: scope === 'track' ? [insert] : [] });
		const control = createAudioTrack({ id: 'reference', clipIds: [reference.id] });
		const otherTracks = createFixtureArray(64, (index) => createAudioTrack({ id: `other-${index}` }));
		const base = createSoundscaperProject({ id: `native-mixer-${scope}`, sampleRate: RATE, sources: [voice, guide],
			clips: [speech, reference], tracks: [programme, control, ...otherTracks], nativePluginStates: [state] });
		const groups = mixerStrips('group'), sends = mixerStrips('send'), cues = mixerStrips('cue');
		if (scope === 'send') sends[0] = { ...sends[0]!, effects: [insert] };
		const send = { kind: 'mixer-node', id: sends[0]!.id } as const;
		const edges = base.mixer.edges.map((edge): MixerEdgeV21 => scope === 'send' && edge.source.kind === 'track'
			&& edge.source.id === programme.id ? { ...edge, kind: 'send', destination: send } : edge);
		if (scope === 'send') edges.push({ id: 'send-to-master', kind: 'assignment', source: send,
			destination: { kind: 'master' }, position: 'post-fader', level: 1, enabled: true, channelMap: [0, 1] });
		const project = createSoundscaperProject({ ...base, mixer: { ...base.mixer, groups, sends, cues, edges } });
		const voicePcm = [new Float32Array(FRAMES).fill(0.25), new Float32Array(FRAMES).fill(-0.125)];
		const guideLeft = createFixtureSamples(FRAMES, (frame) => frame === 0 ? -0 : (frame % 23 - 9) / 64);
		const guidePcm = [guideLeft, guideLeft.map(sample => sample * -0.5)];
		for (const [source, pcm] of [[voice, voicePcm], [guide, guidePcm]] as const) {
			const writer = await sender.project.beginSourceWrite(source.storageKey, source);
			await writer.write(pcm);
			await writer.commit();
		}
		const archive = createSoundscaperScapeNativeRuntime();
		const saved = await archive.exportScapeProject(project, sender.project);
		assert.ok(saved.blob);
		const imported = await archive.importScapeProject(saved.blob, recipient.project, { recover: false });
		const reopened: unknown = await recipient.project.loadProject(imported.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.deepEqual(reopened.mixer, project.mixer);
		assert.deepEqual(recipient.bodies.read(body.bodyId), { ...body, bytes });
		assertPcmChannelsEqual(await readCustodyPcm(recipient.project, guide), guidePcm, 'original signed-zero guide archive PCM');
		const native = createNodeWebAudioEngineFactory(context);
		const mixer = reopened.mixer;
		assert.ok(Object.isFrozen(mixer));
		const originalRack = scope === 'send' ? mixer.sends[0] : reopened.tracks.find(({ id }) => id === programme.id);
		assert.ok(originalRack && Array.isArray(originalRack.effects));
		const originalInsert = originalRack.effects[0];
		assert.ok(originalInsert && typeof originalInsert === 'object');
		const playback = createSoundscaperPlaybackProjectService();
		const expected = voicePcm.map((samples, index) => {
			const pcm = new Float32Array(FRAMES * 2);
			pcm.set(samples);
			pcm.set(guidePcm[index]!, FRAMES);
			pcm[FRAMES] = 0;
			return pcm;
		});
		const buffers = new Map<string, AudioBuffer>();
		for (const source of [voice, guide]) {
			const samples = await readCustodyPcm(recipient.project, source);
			const buffer = new AudioBuffer({ numberOfChannels: samples.length, length: FRAMES, sampleRate: RATE });
			for (const [index, channel] of samples.entries()) buffer.getChannelData(index).set(channel);
			buffers.set(source.id, buffer);
		}
		const collectionsRecreated: number[] = [];
		const mixerRecreated: boolean[] = [];
		let trackRecordsCopied = 0;
		let temporaryTrackRecords = 0;
		const savedTracks = new Set<unknown>(reopened.tracks);
		const originalPush = Array.prototype.push;
		const observedPush = new Proxy(originalPush, { apply(target, receiver: unknown, args: unknown[]) {
			if (savedTracks.has(args[0])) {
				const stack = new Error().stack;
				if (stack?.includes('at dataArray') && stack.includes('at projectNativePluginPlayback')) temporaryTrackRecords += 1;
			}
			return Reflect.apply(target, receiver, args) as unknown;
		} });
		for (const projector of [playback.projectForPlayback, playback.projectForAudioRenderedFallbackDelivery,
			playback.projectForVideoRenderedFallbackDelivery]) {
			let result: Pick<PlaybackProjectProjection<SoundscaperProject>, 'project' | 'featureRequirementsReport'>;
			Array.prototype.push = observedPush;
			try { result = projector(reopened); } finally { Array.prototype.push = originalPush; }
			assert.equal(result.featureRequirementsReport?.items.find(item =>
				item.requirementId === soundscaperNativePluginRequirementId(state.instanceId))?.disposition, 'bypassed');
			assert.deepEqual(result.project.nativePluginStates, [{ ...state, bypassed: true, continuity: 'bypass' }]);
			const target = scope === 'send' ? result.project.mixer.sends[0] : result.project.tracks.find(({ id }) => id === programme.id);
			assert.deepEqual(target?.effects, [{ ...originalInsert, bypassed: true }]);
			assert.deepEqual(result.project.mixer.edges, mixer.edges);
			const engine = native.createEngine();
			try {
				engine.loadProject(projectForRuntimeConsumers(result.project), buffers);
				const output = await engine.renderMix({ startFrame: 0, endFrame: FRAMES * 2, includeTail: false });
				assert.ok(output instanceof AudioBuffer);
				assertPcmChannelsEqual([output.getChannelData(0), output.getChannelData(1)], expected, 'exact projected programme and guide');
			} finally { await engine.dispose(); }
			collectionsRecreated.push((['groups', 'sends', 'cues'] as const).filter(key => result.project.mixer[key] !== mixer[key]).length);
			if (scope === 'send') {
				assert.notEqual(result.project.mixer.sends, mixer.sends);
				assert.strictEqual(result.project.mixer.sends[1], mixer.sends[1]);
			}
			if (result.project.tracks !== reopened.tracks) trackRecordsCopied += reopened.tracks.length;
			assert.strictEqual(result.project.tracks[1], reopened.tracks[1]);
			mixerRecreated.push(result.project.mixer !== mixer);
		}
		assert.deepEqual(collectionsRecreated, scope === 'track' ? [0, 0, 0] : [1, 1, 1]);
		assert.deepEqual(mixerRecreated, [scope === 'send', scope === 'send', scope === 'send']);
		context.diagnostic(`${temporaryTrackRecords} temporary and ${trackRecordsCopied} published track records across three native ${scope} bypass projections`);
		assert.equal(temporaryTrackRecords, 0);
		assert.equal(trackRecordsCopied, scope === 'send' && Object.isFrozen(reopened.tracks) ? 0 : reopened.tracks.length * 3);
		assert.deepEqual(reopened.nativePluginStates, [state]);
		assert.deepEqual(reopened.mixer, project.mixer);
		if (scope === 'send') {
			const readOnly = { ...reopened, tracks: Object.freeze([...reopened.tracks]) };
			assert.strictEqual(playback.projectForPlayback(readOnly).project.tracks, readOnly.tracks);
		}

		const mutable = structuredClone(reopened);
		const projected = playback.projectForPlayback(mutable).project;
		assert.ok(Object.isFrozen(projected.tracks));
		assert.notEqual(projected.tracks, mutable.tracks);
		assert.ok(Object.isFrozen(projected.mixer));
		for (const kind of ['groups', 'sends', 'cues'] as const) {
			assert.ok(Object.isFrozen(projected.mixer[kind]));
			assert.notEqual(projected.mixer[kind], mutable.mixer[kind]);
		}
	});
}

function mixerStrips(prefix: string): MixerStripV21[] {
	return createFixtureArray(64, (index) => ({ id: `${prefix}-${String(index)}`, name: `${prefix} ${String(index)}`,
		color: '#808080', channelCount: 2, gain: 1, pan: 0, mute: false, solo: false, collapsed: false, effectsActive: true, effects: [] }));
}

function openStore(context: TestContext) {
	const project = createSoundscaperEphemeralProjectStore();
	const database = new DatabaseSync(':memory:');
	context.after(async () => { try { await project.close(); } finally { database.close(); } });
	initializeSoundscaperDesktopProjectLibraryDatabase(database);
	const bodies = new SoundscaperNativePluginStateStore(database);
	const native: SoundscaperScapeNativeStore = {
		getNativePluginStateBodyMetadata: id => bodies.read(id),
		loadNativePluginStateBody: id => bodies.read(id)?.bytes ?? null,
		persistNativePluginStateBody(bytes, expected) {
			const state = bodies.put(bytes);
			assert.deepEqual(state, expected);
			return state;
		},
	};
	const store = new Proxy(project as typeof project & SoundscaperScapeNativeStore, { get(target, key) {
		const owner = Object.hasOwn(native, key) ? native : target;
		const value: unknown = Reflect.get(owner, key, owner);
		return typeof value === 'function' ? value.bind(owner) : value;
	} });
	return { project: store, bodies };
}
