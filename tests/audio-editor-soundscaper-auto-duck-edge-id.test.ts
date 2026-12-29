/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createEffect } from '../src/common/editor/effects.js';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;
const FRAMES = 8_192;
const EDGE_ID_LIMIT = 256;
const LEGACY_PREFIX = 'sidechain:auto-duck:';

for (const { name, effectId, collide } of [
	{ name: 'a maximum-size effect ID', effectId: 'x'.repeat(EDGE_ID_LIMIT), collide: false },
	{ name: 'an occupied maximum-size edge ID', effectId: 'ö'.repeat(EDGE_ID_LIMIT - LEGACY_PREFIX.length), collide: true },
	{ name: 'an ordinary occupied edge ID', effectId: 'duck', collide: true },
	{ name: 'an oversized destination ID', effectId: 'x'.repeat(EDGE_ID_LIMIT + 1), collide: false },
]) {
	const expectedRefusal = effectId.length > EDGE_ID_LIMIT;
	void test(`Auto Duck ${expectedRefusal ? 'refuses' : 'selects'} a Control Track after reopening with ${name}`, async context => {
		const fixture = await audioRenderCustody(context);
		const { controller, store } = fixture;
		const voice = createAudioSource({ id: 'voice-pcm', frameCount: FRAMES, sampleRate: SAMPLE_RATE, channelCount: 2 });
		const key = createAudioSource({ id: 'key-pcm', frameCount: FRAMES, sampleRate: SAMPLE_RATE, channelCount: 2 });
		const guide = createAudioSource({ id: 'guide-pcm', frameCount: FRAMES, sampleRate: SAMPLE_RATE, channelCount: 1 });
		const voiceClip = createAudioClip({ id: 'voice-clip', sourceId: voice.id, durationFrames: FRAMES });
		const keyClip = createAudioClip({ id: 'key-clip', sourceId: key.id, durationFrames: FRAMES });
		const guideClip = createAudioClip({ id: 'guide-clip', sourceId: guide.id, timelineStartFrame: FRAMES, durationFrames: FRAMES });
		const duck = createEffect('audacity-auto-duck', { id: effectId, enabled: false,
			params: { duckAmountDb: -12, thresholdDb: -24, maximumPause: 0, outerFadeDown: 0, outerFadeUp: 0 } });
		const base = createSoundscaperProject({ id: 'auto-duck-detector-identity', sampleRate: SAMPLE_RATE,
			sources: [voice, key, guide], clips: [voiceClip, keyClip, guideClip], tracks: [
				createAudioTrack({ id: 'voice', clipIds: [voiceClip.id], effects: [duck] }),
				createAudioTrack({ id: 'key', clipIds: [keyClip.id], mute: true }),
				createAudioTrack({ id: 'guide', clipIds: [guideClip.id] }),
			],
		});
		const occupiedId = `${LEGACY_PREFIX}${effectId}`;
		const authored = collide ? createSoundscaperProject({ ...base,
			mixer: { ...base.mixer, edges: base.mixer.edges.map(edge => edge.source.kind === 'track' && edge.source.id === 'guide'
				? { ...edge, id: occupiedId } : edge) },
		}) : base;
		const voicePcm = [new Float32Array(FRAMES).fill(0.125), new Float32Array(FRAMES).fill(-0.0625)];
		const keyPcm = [new Float32Array(FRAMES).fill(0.5), new Float32Array(FRAMES).fill(-0.5)];
		const guidePcm = [createFixtureSamples(FRAMES, (frame) => frame === 0 ? -0 : (frame % 23 - 9) / 64)];
		await fixture.open(authored, new Map([[voice.id, voicePcm], [key.id, keyPcm], [guide.id, guidePcm]]));
		const opened = clipboardProject(controller.project);
		const mixBefore = await fixture.render(FRAMES * 2);
		assert.deepEqual(mixBefore.map(channel => channel[FRAMES / 2]), [0.125, -0.0625]);
		const selectControlTrack = () => controller.actions.effects.update('track', 'voice', effectId, { context: { controlTrackId: 'key' } });
		if (expectedRefusal) {
			assert.throws(selectControlTrack, /at most 256 characters/u);
			assert.deepEqual(clipboardProject(controller.project), opened);
			assertPcmChannelsEqual(await fixture.render(FRAMES * 2), mixBefore, 'a refused route change leaves the mix unchanged');
			return;
		}
		await selectControlTrack();
		const keyed = clipboardProject(controller.project);
		const [route] = keyed.mixer.edges.filter(edge => edge.kind === 'sidechain');
		assert.ok(route && route.id.length <= EDGE_ID_LIMIT);
		assert.notEqual(route.id, occupiedId);
		if (effectId === 'duck') assert.equal(route.id, `${occupiedId}:`);
		assert.deepEqual(route.source, { kind: 'track', id: 'key' });
		assert.deepEqual(route.destination, { kind: 'effect-sidechain', strip: { kind: 'track', id: 'voice' }, effectId });
		assert.deepEqual(route.channelMap, [0, 1]);
		assert.deepEqual(keyed.mixer.edges.filter(({ id }) => id !== route.id), opened.mixer.edges);
		await controller.actions.effects.update('track', 'voice', effectId, { enabled: true });
		const mixAfter = await fixture.render(FRAMES * 2);
		const attenuation = Math.fround(0.125 * (10 ** (-12 / 20)));
		assert.ok(Math.abs(mixAfter[0]![FRAMES / 2]! - attenuation) < 0.000001);
		assertPcmChannelsEqual(mixAfter.map(channel => channel.subarray(FRAMES)),
			mixBefore.map(channel => channel.subarray(FRAMES)), 'independent guide mix');
		assertPcmChannelsEqual(await readCustodyPcm(store, guide), guidePcm, 'unchanged signed-zero guide PCM');
		await controller.actions.edit.undo();
		await controller.actions.edit.undo();
		assert.deepEqual(clipboardProject(controller.project).mixer, opened.mixer);
		assertPcmChannelsEqual(await fixture.render(FRAMES * 2), mixBefore, 'Undo restores exact unkeyed programme');
		await selectControlTrack();
		assert.deepEqual(clipboardProject(controller.project).mixer, keyed.mixer, 'repeating the edit allocates the same route identity');
	});
}
