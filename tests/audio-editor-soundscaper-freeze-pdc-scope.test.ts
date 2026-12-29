/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeAudioTrackFreezeV1 } from '../src/common/editor/audio-track-freeze-v21.ts';
import { createEffect } from '../src/common/editor/effects.js';
import { compileProjectPathPdcPlanV21 } from '../src/common/editor/engine/project-path-pdc-plan-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperAudioFreezeActions } from '../src/soundscaper/editor-audio-track-freeze-actions.ts';
import { planFreezeRange, renderFreezeBody } from '../src/soundscaper/editor-audio-track-freeze-render.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;
const FRAME_COUNT = 768;
const START_FRAME = 512;

for (const effectsActive of [true, false]) {
	void test(`Freeze compiles just the captured rack with track inserts ${effectsActive ? 'active' : 'bypassed'}`, async context => {
		const fixture = await audioRenderCustody(context);
		const { controller, store, playback, native } = fixture;
		const source = createAudioSource({ id: 'voice-source', sampleRate: SAMPLE_RATE, frameCount: FRAME_COUNT, channelCount: 1 });
		const referenceSource = createAudioSource({ ...source, id: 'guide-source', storageKey: 'guide-source' });
		const voice = createAudioClip({ id: 'voice-clip', sourceId: source.id, timelineStartFrame: START_FRAME, durationFrames: FRAME_COUNT });
		const guide = createAudioClip({ id: 'guide-clip', sourceId: referenceSource.id, timelineStartFrame: 192, durationFrames: FRAME_COUNT });
		const track = createAudioTrack({ id: 'voice', clipIds: [voice.id], effectsActive, effects: [
			createEffect('compressor', { id: 'voice-compressor', params: { threshold: -18, ratio: 8 } }),
			createEffect('compressor', { id: 'disabled', enabled: false }),
			{ ...createEffect('compressor', { id: 'bypassed' }), bypassed: true },
		] });
		const guides = createFixtureArray(64, (index) => createAudioTrack({ id: `guide-${index}`,
			clipIds: index === 0 ? [guide.id] : [], effects: [createEffect('compressor', { id: `guide-effect-${index}` })],
		}));
		const authored = createSoundscaperProject({ id: 'freeze-pdc-scope', sampleRate: SAMPLE_RATE,
			sources: [source, referenceSource], clips: [voice, guide], tracks: [track, ...guides],
		});
		const voicePcm = createFixtureSamples(FRAME_COUNT, (frame) => frame === 0 ? -0 : (frame % 23 - 11) / 16);
		const guidePcm = createFixtureSamples(FRAME_COUNT, (frame) => frame === 0 ? -0 : (frame % 11 - 5) / 32);
		await fixture.open(authored, new Map([[source.id, [voicePcm]], [referenceSource.id, [guidePcm]]]));
		const opened = clipboardProject(controller.project);
		const expectedLatency = effectsActive ? 288 : 0;
		const completePlan = compileProjectPathPdcPlanV21(opened, { sampleRate: SAMPLE_RATE });
		assert.equal(completePlan.freezeLatencyFramesByTrack.get(track.id), expectedLatency);
		assert.equal(completePlan.freezeLatencyFramesByTrack.get(guides[0]!.id), 288);
		const isolated = createSoundscaperProject({ id: 'isolated-voice', sampleRate: SAMPLE_RATE,
			sources: [source], clips: [voice], tracks: [track],
		});
		const range = planFreezeRange(isolated, track.id);
		const reference = await renderFreezeBody(store, { project: isolated }, native.createEngine,
			{ project: isolated, trackId: track.id, sampleRate: SAMPLE_RATE, ...range });
		assert.ok(reference.body.channels[0]!.some(sample => Math.abs(sample) > 0.05));

		const preRolls: (number | false | undefined)[] = [];
		const freeze = createSoundscaperAudioFreezeActions({ store, playback }, controller, { createRenderEngine() {
			const engine = native.createEngine();
			const render = engine.renderTrack.bind(engine);
			context.mock.method(engine, 'renderTrack', (id: Parameters<typeof render>[0], options: Parameters<typeof render>[1]) => {
				preRolls.push(options?.preRollFrames);
				return render(id, options);
			});
			return engine;
		} });
		const freezeObject = Object.freeze;
		let unrelatedPdcRacks = 0;
		const observed = context.mock.method(Object, 'freeze', (value: unknown) => {
			if (value && typeof value === 'object' && 'key' in value && typeof value.key === 'string'
				&& value.key.startsWith('track:guide-') && 'rackLatencyFrames' in value
				&& new Error().stack?.includes('at renderFreezeBody')) unrelatedPdcRacks++;
			return freezeObject(value);
		});
		try { await freeze.actions.freeze(track.id); }
		finally { observed.mock.restore(); await freeze.dispose(); }

		const frozen = clipboardProject(controller.project);
		const frozenTrack = frozen.tracks[0];
		assert.ok(frozenTrack?.type === 'audio');
		const relationship = normalizeAudioTrackFreezeV1(frozenTrack.audioFreeze);
		const render = frozen.sources.find(({ id }) => id === relationship.derivedSourceId);
		assert.ok(render?.kind === 'audio');
		assert.deepEqual(preRolls, [expectedLatency]);
		assert.deepEqual([relationship.renderStartFrame, relationship.renderFrameCount], [START_FRAME, range.renderFrameCount]);
		assert.deepEqual(frozen.tracks.slice(1), opened.tracks.slice(1));
		assert.deepEqual(frozen.mixer, opened.mixer);
		assertPcmChannelsEqual(await readCustodyPcm(store, render), reference.body.channels, 'exact isolated Freeze PCM');
		assertPcmChannelsEqual(await readCustodyPcm(store, source), [voicePcm], 'unchanged recorded voice');
		assertPcmChannelsEqual(await readCustodyPcm(store, referenceSource), [guidePcm], 'unchanged signed-zero guide');
		assert.equal(unrelatedPdcRacks, 0, 'single-track Freeze must skip unrelated mixer PDC racks');
	});
}
