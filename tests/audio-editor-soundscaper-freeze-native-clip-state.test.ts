/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { normalizeAudioTrackFreezeV1 } from '../src/common/editor/audio-track-freeze-v21.ts';
import { nativePluginOfflineInstanceIds } from '../src/common/editor/engine/native-plugin-offline-admission.ts';
import type { EngineProject } from '../src/common/editor/engine/types.ts';
import { createNativePluginEffect } from '../src/common/editor/native-plugin-effect.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperAudioFreezeActions } from '../src/soundscaper/editor-audio-track-freeze-actions.ts';
import { assertCurrentSoundscaperFreezeProject, captureSoundscaperFreezeProject } from '../src/soundscaper/editor-audio-track-freeze-currency.ts';
import { createSoundscaperNativePluginActions } from '../src/soundscaper/editor-native-plugin-actions.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;
const FRAME_COUNT = 128;
const START_FRAME = 256;
const NATIVE_DIGEST = 'soundscaper.audio-freeze.native-state-sha256-v1';

void test('changing a native clip effect state retires its frozen PCM and in-flight Freeze ticket', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, store, playback } = fixture;
	const voice = createAudioSource({ id: 'voice-source', sampleRate: SAMPLE_RATE, frameCount: FRAME_COUNT, channelCount: 1 });
	const guide = createAudioSource({ id: 'guide-source', sampleRate: SAMPLE_RATE, frameCount: FRAME_COUNT, channelCount: 1 });
	const clip = createAudioClip({ id: 'voice-clip', sourceId: voice.id, timelineStartFrame: START_FRAME, durationFrames: FRAME_COUNT });
	const guideClip = createAudioClip({ id: 'guide-clip', sourceId: guide.id, timelineStartFrame: START_FRAME * 2, durationFrames: FRAME_COUNT });
	const track = createAudioTrack({ id: 'voice', clipIds: [clip.id] });
	const guideTrack = createAudioTrack({ id: 'guide', clipIds: [guideClip.id] });
	const project = createSoundscaperProject({ id: 'freeze-native-clip-state', sampleRate: SAMPLE_RATE,
		sources: [voice, guide], clips: [clip, guideClip], tracks: [track, guideTrack] });
	const voicePcm = createFixtureSamples(FRAME_COUNT, (frame) => frame === 0 ? -0 : (frame % 23 - 11) / 32);
	const guidePcm = createFixtureSamples(FRAME_COUNT, (frame) => frame === 0 ? -0 : (frame % 11 - 5) / 16);
	await fixture.open(project, new Map([[voice.id, [voicePcm]], [guide.id, [guidePcm]]]));
	const originalState = nativeState('voice-clip-instance', Uint8Array.of(0, 0x7f, 0xff));
	const effect = createNativePluginEffect({ id: 'voice-clip-effect', type: 'native-plugin', enabled: true, bypassed: false,
		params: { instanceId: originalState.instanceId, latencyFrames: 0 },
		context: { format: originalState.format, stablePluginId: originalState.stablePluginId, binarySha256: originalState.binarySha256 } });
	controller.actions.edit.commit({ type: 'effect/add', scope: 'clip', trackId: clip.id, effect });
	const nativeActions = createSoundscaperNativePluginActions(controller);
	nativeActions.upsert(originalState);
	const vendorPcm = Float32Array.from(voicePcm, sample => sample * 0.5);
	let renderProject: EngineProject | null = null;
	const binding = createSoundscaperAudioFreezeActions({ store, playback }, controller, {
		createId: kind => `clip-native-freeze-${kind}`,
		createRenderEngine: () => ({
			loadProject(document) { renderProject = document; },
			async renderTrack(trackId, options) {
				assert.equal(trackId, track.id);
				assert.deepEqual(nativePluginOfflineInstanceIds(renderProject, { trackId, includeMaster: false }), [originalState.instanceId]);
				assert.deepEqual(renderProject?.nativePluginStates, [originalState]);
				assert.equal(options?.outputFrames, FRAME_COUNT);
				// The fixture substitutes only the vendor processor's PCM result.
				return { channels: [vendorPcm] };
			},
			async dispose() { /* No external vendor host was started. */ },
		}),
	});
	context.after(binding.dispose);
	await binding.actions.freeze(track.id);
	const frozen = clipboardProject(controller.project);
	const savedTrack = frozen.tracks[0];
	assert.ok(savedTrack?.type === 'audio');
	const receipt = normalizeAudioTrackFreezeV1(savedTrack.audioFreeze);
	assert.deepEqual([receipt.renderStartFrame, receipt.renderFrameCount], [START_FRAME, FRAME_COUNT]);
	assert.equal(binding.actions.getStatus(track.id), 'fresh');
	const derived = frozen.sources.find(({ id }) => id === receipt.derivedSourceId);
	assert.ok(derived?.kind === 'audio');
	assertPcmChannelsEqual(await readCustodyPcm(store, derived), [vendorPcm], 'fresh native clip render');
	const ticket = captureSoundscaperFreezeProject(controller, frozen, track.id);
	nativeActions.upsert(nativeState('independent-guide-instance', Uint8Array.of(2, 4, 8)));
	assert.equal(binding.actions.getStatus(track.id), 'fresh');
	assert.doesNotThrow(() => assertCurrentSoundscaperFreezeProject(controller, ticket));

	nativeActions.upsert(nativeState(originalState.instanceId, Uint8Array.of(0xff, 0x7f, 0)));
	const changed = clipboardProject(controller.project);
	assert.equal(binding.actions.getStatus(track.id), 'stale');
	assert.throws(() => assertCurrentSoundscaperFreezeProject(controller, ticket), { name: 'AbortError' });
	assert.deepEqual(playback.projectForPlayback(changed).requiredAudioSourceIds, []);
	assert.deepEqual(playback.projectForAudioRenderedFallbackDelivery(changed).requiredAudioSourceIds, []);
	assert.deepEqual(playback.projectForVideoRenderedFallbackDelivery(changed).requiredAudioSourceIds, []);
	assert.deepEqual(changed.clips, frozen.clips);
	assertPcmChannelsEqual(await readCustodyPcm(store, voice), [voicePcm], 'unchanged editable voice');
	assertPcmChannelsEqual(await readCustodyPcm(store, guide), [guidePcm], 'unchanged signed-zero guide');
	await assert.rejects(binding.actions.commit(track.id), /native plug-in state changed/u);
	assert.deepEqual(clipboardProject(controller.project), changed);
	await controller.actions.edit.undo();
	assert.equal(binding.actions.getStatus(track.id), 'fresh');
	assert.deepEqual(playback.projectForPlayback(clipboardProject(controller.project)).requiredAudioSourceIds, [derived.id]);
	await controller.actions.edit.redo();
	await controller.actions.project.save();
	assert.equal((await controller.actions.project.close(changed.id)).closed, true);
	await controller.actions.project.openById(changed.id);
	const reopened = clipboardProject(controller.project);
	assert.deepEqual(reopened.nativePluginStates, changed.nativePluginStates);
	assert.equal(binding.actions.getStatus(track.id), 'stale');
	assertPcmChannelsEqual(await readCustodyPcm(store, derived), [vendorPcm], 'retained non-current render for Undo');

	const legacy = createSoundscaperProject({ ...frozen, tracks: frozen.tracks.map(candidate => {
		if (candidate.id !== track.id) return candidate;
		const extensions = { ...candidate.opaqueExtensions };
		assert.equal(typeof extensions[NATIVE_DIGEST], 'string');
		delete extensions[NATIVE_DIGEST];
		return { ...candidate, opaqueExtensions: extensions };
	}) });
	await playback.prepareProjectForActivation?.(legacy);
	assert.equal(playback.getFreezeStatus(legacy, track.id), 'stale', 'a preexisting unbound clip state has no Freeze authority');
});

function nativeState(instanceId: string, bytes: Uint8Array) {
	const sha256 = createHash('sha256').update(bytes).digest('hex');
	return { instanceId, format: 'clap' as const, stablePluginId: 'fixture.clip-state', binarySha256: 'ae'.repeat(32),
		stateBody: { kind: 'native-plugin-state' as const, bodyId: `native-plugin-state:${sha256}`, sha256, byteLength: bytes.byteLength },
		enabled: true, bypassed: false, continuity: 'live' as const, latencySamples: 0 };
}
