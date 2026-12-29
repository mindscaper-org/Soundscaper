/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createEffect } from '../src/common/editor/effects.js';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const RATE = 48_000;
const FRAMES = 1_024;
const GUIDE_START = 4_096;

void test('reopened rack effect replacement checks automation descriptors only on the edited strip', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, store } = fixture;
	const programme = createAudioSource({ id: 'dialogue-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 1 });
	const guide = createAudioSource({ id: 'guide-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 1 });
	const dialogueClip = createAudioClip({ id: 'dialogue-clip', sourceId: programme.id, durationFrames: FRAMES });
	const guideClip = createAudioClip({ id: 'guide-clip', sourceId: guide.id, timelineStartFrame: GUIDE_START, durationFrames: FRAMES });
	const filter = createEffect('highpass', { id: 'shared-filter', params: { frequency: 6_000, q: 1 } });
	const voice = createAudioTrack({ id: 'voice', clipIds: [dialogueClip.id], effectsActive: true, effects: [filter] });
	const guides = createFixtureArray(32, (index) => createAudioTrack({ id: `guide-track-${String(index)}`,
		clipIds: index === 0 ? [guideClip.id] : [], effectsActive: false, effects: [filter] }));
	const lane = (trackId: string, value: number) => ({
		id: `${trackId}:cutoff`, timebase: 'absolute-samples',
		address: { kind: 'effect', strip: { kind: 'track', id: trackId }, effectId: filter.id, parameterId: 'frequency' },
		points: [{ id: `${trackId}:opening`, position: 0, value }], segments: [],
	});
	const project = createSoundscaperProject({ id: 'scoped-effect-replacement', sampleRate: RATE,
		sources: [programme, guide], clips: [dialogueClip, guideClip], tracks: [voice, ...guides],
		automationLanes: [lane(voice.id, 6_000), ...guides.map(({ id }) => lane(id, 1_200))],
	});
	const programmePcm = createFixtureSamples(FRAMES, (frame) => Math.sin(2 * Math.PI * frame / 48) / 16);
	const guidePcm = createFixtureSamples(FRAMES, (frame) => frame === 0 ? -0 : (frame % 23 + 1) / 64);
	await fixture.open(project, new Map([[programme.id, [programmePcm]], [guide.id, [guidePcm]]]));
	const opening = clipboardProject(controller.project);
	const before = await fixture.render(GUIDE_START + FRAMES);
	const freeze = Object.freeze;
	const observed: string[] = [];
	const observation = context.mock.method(Object, 'freeze', (value: unknown) => {
		if (value && typeof value === 'object' && 'address' in value && value.address && typeof value.address === 'object'
			&& 'effectId' in value.address && value.address.effectId === filter.id
			&& 'parameterId' in value.address && (value.address.parameterId === 'frequency' || value.address.parameterId === 'threshold')
			&& 'strip' in value.address && value.address.strip && typeof value.address.strip === 'object'
			&& 'id' in value.address.strip && typeof value.address.strip.id === 'string'
			&& new Error().stack?.includes('at reconcileLanesAfterInheritedCommand')) observed.push(value.address.strip.id);
		return freeze(value);
	});
	try { await controller.actions.effects.update('track', voice.id, filter.id, { type: 'compressor', params: { threshold: -6 } }); }
	finally { observation.mock.restore(); }
	const edited = clipboardProject(controller.project);
	const editedVoice = edited.tracks[0];
	assert.ok(editedVoice?.type === 'audio');
	assert.equal(editedVoice.effects?.[0]?.type, 'compressor');
	assert.deepEqual(edited.automationLanes, opening.automationLanes.filter(({ id }) => id !== `${voice.id}:cutoff`));
	assert.deepEqual(edited.tracks.slice(1), opening.tracks.slice(1));
	const after = await fixture.render(GUIDE_START + FRAMES);
	assert.ok(after[0]!.slice(0, FRAMES).some((sample, frame) => Math.abs(sample - before[0]![frame]!) > 0.01));
	assert.deepEqual(edited.clips, opening.clips);
	assertPcmChannelsEqual(await readCustodyPcm(store, programme), [programmePcm], 'unchanged programme source PCM');
	assertPcmChannelsEqual(await readCustodyPcm(store, guide), [guidePcm], 'unchanged signed-zero guide source PCM');
	await controller.actions.edit.undo();
	assert.deepEqual(clipboardProject(controller.project).automationLanes, opening.automationLanes);
	await controller.actions.edit.redo();
	assert.deepEqual(clipboardProject(controller.project).automationLanes, edited.automationLanes);
	assert.deepEqual(observed, [voice.id], 'only the replacement compressor should rebuild its automation descriptors');
});
