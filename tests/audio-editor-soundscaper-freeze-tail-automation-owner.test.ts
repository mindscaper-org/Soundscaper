/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeAudioTrackFreezeV1 } from '../src/common/editor/audio-track-freeze-v21.ts';
import { createEffect } from '../src/common/editor/effects.js';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperAudioFreezeActions } from '../src/soundscaper/editor-audio-track-freeze-actions.ts';
import { planFreezeRange, renderFreezeBody } from '../src/soundscaper/editor-audio-track-freeze-render.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

void test('Freeze tail honors a filter lane only on the filter owner', () => {
	const clipFrames = 48;
	const source = createAudioSource({ id: 'editorial-source', frameCount: clipFrames, sampleRate: 48_000, channelCount: 1 });
	const effect = { id: 'shared-local-filter-id', type: 'highpass', enabled: true, params: { frequency: 1_000, q: 1 } };
	const disabledDelay = createEffect('delay', { id: 'disabled-voice-delay', enabled: false });
	const voice = createAudioClip({ id: 'voice-line', sourceId: source.id, durationFrames: clipFrames });
	const guide = createAudioClip({ id: 'guide-line', sourceId: source.id, durationFrames: clipFrames });
	const tracks = [createAudioTrack({ id: 'voice', clipIds: [voice.id], effects: [disabledDelay, effect] }),
		createAudioTrack({ id: 'guide', clipIds: [guide.id], effects: [effect] })];
	const project = createSoundscaperProject({ id: 'freeze-tail-automation-owner',
		sampleRate: 48_000, tracks, clips: [voice, guide], sources: [source] });
	const automate = (trackId: string) => createSoundscaperProject({ ...project, automationLanes: [{
		id: 'filter-frequency', timebase: 'absolute-samples',
		address: { kind: 'effect', strip: { kind: 'track', id: trackId }, effectId: effect.id, parameterId: 'frequency' },
		points: [{ id: 'slow-contour', position: 0, value: 10 }], segments: [],
	}] });
	const staticVoice = planFreezeRange(project, 'voice');
	const automatedVoice = planFreezeRange(automate('voice'), 'voice');
	assert.deepEqual(staticVoice, { renderStartFrame: 0, renderFrameCount: 364 });
	assert.deepEqual(automatedVoice, { renderStartFrame: 0, renderFrameCount: 46_015 });
	assert.ok(planFreezeRange(automate('guide'), 'guide').renderFrameCount > planFreezeRange(project, 'guide').renderFrameCount);
	assert.deepEqual(planFreezeRange(automate('guide'), 'voice'), staticVoice);
	const automatedGuide = automate('guide');
	let unrelatedPointReads = 0;
	const observedGuide = { ...automatedGuide, automationLanes: [new Proxy(automatedGuide.automationLanes[0]!, {
		getOwnPropertyDescriptor(target, property) {
			if (property === 'points') unrelatedPointReads += 1;
			return Reflect.getOwnPropertyDescriptor(target, property);
		},
	})] };
	assert.deepEqual(planFreezeRange(observedGuide, 'voice'), staticVoice);
	assert.equal(unrelatedPointReads, 0);

	const clipRack = createAudioClip({ ...voice, effects: [effect] });
	const clipAndTrack = createSoundscaperProject({ ...automate('voice'), clips: [clipRack, guide] });
	assert.deepEqual(planFreezeRange(clipAndTrack, 'voice'), {
		renderStartFrame: 0, renderFrameCount: automatedVoice.renderFrameCount + staticVoice.renderFrameCount - clipFrames,
	});
});

for (const rack of ['empty', 'bypassed', 'disabled-insert'] as const) {
	void test(`freezing a reopened clip retains its echo and skips unused automation when the track rack is ${rack}`, async context => {
		const fixture = await audioRenderCustody(context);
		const { controller, store, playback, native } = fixture;
		const sampleRate = 48_000;
		const source = createAudioSource({ id: 'echo-voice', sampleRate, frameCount: 4_800, channelCount: 1 });
		const guide = createAudioSource({ id: 'echo-guide', sampleRate, frameCount: 64, channelCount: 1 });
		const voiceClip = createAudioClip({ id: 'echo-clip', sourceId: source.id, durationFrames: source.frameCount,
			effects: [createEffect('delay', { params: { time: 0.05, feedback: 0, mix: 1 } })],
		});
		const guideClip = createAudioClip({ id: 'guide-clip', sourceId: guide.id, timelineStartFrame: 8_192, durationFrames: guide.frameCount });
		const track = createAudioTrack({ id: 'voice', clipIds: [voiceClip.id], effectsActive: rack !== 'bypassed',
			effects: rack === 'empty' ? [] : [createEffect('delay', {
				enabled: rack !== 'disabled-insert', params: { time: 0.025, feedback: 0, mix: 1 },
			})],
		});
		const guides = createFixtureArray(64, (index) => createAudioTrack({ id: `guide-track-${String(index)}`,
			clipIds: index === 0 ? [guideClip.id] : [],
		}));
		const project = createSoundscaperProject({ id: `freeze-tail-${rack}`, sampleRate,
			sources: [source, guide], clips: [voiceClip, guideClip], tracks: [track, ...guides],
			automationLanes: guides.map(({ id }) => ({ id: `${id}-gain`, timebase: 'absolute-samples',
				address: { kind: 'strip', strip: { kind: 'track', id }, parameterId: 'gain' },
				points: [{ id: `${id}-point`, position: 0, value: 0.5 }], segments: [],
			})),
		});
		const voicePcm = new Float32Array(source.frameCount);
		voicePcm[voicePcm.length - 1] = 0.5;
		const guidePcm = createFixtureSamples(guide.frameCount, (frame) => frame === 0 ? -0 : (frame % 23 - 9) / 64);
		await fixture.open(project, new Map([[source.id, [voicePcm]], [guide.id, [guidePcm]]]));
		const opened = clipboardProject(controller.project);
		const renderFrameCount = 7_200;
		const reference = await renderFreezeBody(store, controller, native.createEngine,
			{ project: opened, trackId: track.id, sampleRate, renderStartFrame: 0, renderFrameCount });
		assert.ok(reference.body.channels[0]!.some((sample, frame) => frame >= source.frameCount && sample > 0.25));
		const freeze = createSoundscaperAudioFreezeActions({ store, playback }, controller, { createRenderEngine: native.createEngine });
		let guideAddresses = 0;
		const freezeObject = Object.freeze;
		const observe = context.mock.method(Object, 'freeze', (value: unknown) => {
			if (value && typeof value === 'object' && 'parameterId' in value && value.parameterId === 'gain'
				&& new Error().stack?.includes('at soundscaperFreezeTailFrames')) guideAddresses++;
			return freezeObject(value);
		});
		try { await freeze.actions.freeze(track.id); }
		finally { observe.mock.restore(); await freeze.dispose(); }
		const frozen = clipboardProject(controller.project);
		const owner = frozen.tracks.find(({ id }) => id === track.id);
		assert.ok(owner?.type === 'audio');
		const savedFreeze = normalizeAudioTrackFreezeV1(owner.audioFreeze);
		assert.equal(savedFreeze.renderFrameCount, renderFrameCount);
		const derived = frozen.sources.find(({ id }) => id === savedFreeze.derivedSourceId);
		assert.ok(derived?.kind === 'audio');
		assertPcmChannelsEqual(await readCustodyPcm(store, derived), reference.body.channels, 'exact clip echo PCM');
		assertPcmChannelsEqual(await readCustodyPcm(store, guide), [guidePcm], 'independent guide PCM');
		assert.deepEqual(frozen.automationLanes, opened.automationLanes);
		assert.equal(guideAddresses, 0, 'a rack that adds no track tail needs no automation addresses');
	});
}
