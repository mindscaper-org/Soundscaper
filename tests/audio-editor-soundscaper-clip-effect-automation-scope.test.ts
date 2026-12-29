/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const RATE = 48_000;
const FRAMES = 1_024;
const SUFFIX_START = 4_096;

void test('Repeat on a reopened selected clip scopes its automation ripple to the affected tracks', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, store } = fixture;
	const voice = createAudioSource({ id: 'clip-voice-pcm', sampleRate: RATE, frameCount: FRAMES, channelCount: 1 });
	const guide = createAudioSource({ id: 'clip-guide-pcm', sampleRate: RATE, frameCount: 64, channelCount: 1 });
	const repeated = createAudioClip({ id: 'repeated-phrase', sourceId: voice.id, durationFrames: FRAMES });
	const suffix = createAudioClip({ id: 'voice-suffix', sourceId: voice.id, timelineStartFrame: SUFFIX_START, durationFrames: FRAMES });
	const guideClips = createFixtureArray(64, (index) => createAudioClip({ id: `guide-phrase-${String(index)}`,
		sourceId: guide.id, anchor: 'musical', musicalStartBeat: { num: 16 + index, den: 8 }, durationFrames: guide.frameCount,
	}));
	const voiceTrack = createAudioTrack({ id: 'voice', clipIds: [repeated.id, suffix.id] });
	const guideTrack = createAudioTrack({ id: 'guides', clipIds: guideClips.map(({ id }) => id) });
	const project = createSoundscaperProject({ id: 'clip-effect-automation-scope', sampleRate: RATE, sources: [voice, guide],
		tracks: [voiceTrack, guideTrack], clips: [repeated, suffix, ...guideClips], automationLanes: [
			{ id: 'voice-gain', address: { kind: 'strip', strip: { kind: 'track', id: voiceTrack.id }, parameterId: 'gain' },
				timebase: 'absolute-samples', points: [{ id: 'voice-start', position: 0, value: 1 },
					{ id: 'voice-later', position: SUFFIX_START, value: 0.25 }], segments: [{ kind: 'linear' }],
			},
			{ id: 'guide-gain', address: { kind: 'strip', strip: { kind: 'track', id: guideTrack.id }, parameterId: 'gain' },
				timebase: 'absolute-samples', points: [{ id: 'guide-start', position: SUFFIX_START, value: 0.5 }], segments: [],
			},
			{ id: 'master-gain', address: { kind: 'strip', strip: { kind: 'master' }, parameterId: 'gain' },
				timebase: 'absolute-samples', points: [{ id: 'master-start', position: SUFFIX_START, value: 0.75 }], segments: [],
			},
		],
	});
	const voicePcm = createFixtureSamples(FRAMES, (frame) => (frame % 23 + 1) / 128);
	const guidePcm = createFixtureSamples(guide.frameCount, (frame) => frame === 0 ? -0 : (frame % 11 - 5) / 32);
	await fixture.open(project, new Map([[voice.id, [voicePcm]], [guide.id, [guidePcm]]]));
	await controller.actions.edit.commit({ type: 'selection/set', startFrame: 0, endFrame: 0, trackIds: [voiceTrack.id], clipIds: [repeated.id] });
	const original = clipboardProject(controller.project);
	const freeze = Object.freeze;
	let guideProjections = 0;
	const involved = new Set<string>();
	const observe = context.mock.method(Object, 'freeze', (value: unknown) => {
		if (value && typeof value === 'object' && 'coordinateDomain' in value && value.coordinateDomain === 'resolved-samples'
			&& 'id' in value && typeof value.id === 'string' && new Error().stack?.includes('at renderedClipReplacementPlan')) {
			if (value.id.startsWith('guide-phrase-')) guideProjections++;
			else involved.add(value.id);
		}
		return freeze(value);
	});
	try { await controller.actions.effects.applySelection({ type: 'audacity-repeat', params: { count: 1 } }); }
	finally { observe.mock.restore(); }
	const result = clipboardProject(controller.project);
	const phrase = result.clips.find(({ id }) => id === repeated.id);
	assert.ok(phrase?.kind === 'audio');
	assert.deepEqual([phrase.timelineStartFrame, phrase.durationFrames], [0, FRAMES * 2]);
	assert.equal(result.clips.find(({ id }) => id === suffix.id)?.timelineStartFrame, SUFFIX_START + FRAMES);
	assert.equal(result.automationLanes[0]?.points.find(({ id }) => id === 'voice-later')?.position, SUFFIX_START + FRAMES);
	assert.deepEqual(result.automationLanes.slice(1), original.automationLanes.slice(1));
	assert.deepEqual(result.clips.filter(({ sourceId }) => sourceId === guide.id), original.clips.filter(({ sourceId }) => sourceId === guide.id));
	const rendered = result.sources.find(({ id }) => id === phrase.sourceId);
	assert.ok(rendered?.kind === 'audio');
	assertPcmChannelsEqual(await readCustodyPcm(store, rendered), [Float32Array.from([...voicePcm, ...voicePcm])], 'exact repeated clip PCM');
	assertPcmChannelsEqual(await readCustodyPcm(store, guide), [guidePcm], 'independent guide PCM');
	await controller.actions.edit.undo();
	assert.deepEqual(clipboardProject(controller.project).clips, original.clips);
	assert.deepEqual(clipboardProject(controller.project).automationLanes, original.automationLanes);
	await controller.actions.edit.redo();
	assert.deepEqual(clipboardProject(controller.project).clips, result.clips);
	assert.deepEqual(involved, new Set([repeated.id, suffix.id]));
	assert.equal(guideProjections, 0, 'unrelated musical guides need no ripple coordinate projection');
});

void test('rendered replacement keeps the suffix automation of a grouped companion track in scope', () => {
	const source = createAudioSource({ id: 'group-pcm', sampleRate: RATE, frameCount: 64, channelCount: 1 });
	const tracks = ['dialogue', 'double'].map(id => createAudioTrack({ id, clipIds: [`${id}-phrase`, `${id}-later`] }));
	const project = createSoundscaperProject({ id: 'clip-effect-related-tracks', sampleRate: RATE, sources: [source], tracks,
		clips: tracks.flatMap(({ id }) => [
			createAudioClip({ id: `${id}-phrase`, sourceId: source.id, timelineStartFrame: 10, durationFrames: 4 }),
			createAudioClip({ id: `${id}-later`, sourceId: source.id, timelineStartFrame: 20, durationFrames: 4 }),
		]),
		automationLanes: tracks.map(({ id }) => ({ id: `${id}-gain`, timebase: 'absolute-samples',
			address: { kind: 'strip', strip: { kind: 'track', id }, parameterId: 'gain' },
			points: [{ id: `${id}-point`, position: 30, value: 0.5 }], segments: [],
		})),
	});
	const grouped = applySoundscaperProjectCommand(project, { type: 'clip/group', clipIds: ['dialogue-phrase', 'double-phrase'], groupId: 'takes' });
	const result = applySoundscaperProjectCommand(grouped, { type: 'clip/render-replace-many', entries: [{
		clipId: 'dialogue-phrase', source: createAudioSource({ id: 'rendered-phrase', sampleRate: RATE, frameCount: 8, channelCount: 1 }),
	}] });
	assert.deepEqual(result.clips.map(({ id, timelineStartFrame, durationFrames }) => [id, timelineStartFrame, durationFrames]), [
		['dialogue-phrase', 10, 8], ['dialogue-later', 24, 4], ['double-phrase', 10, 8], ['double-later', 24, 4],
	]);
	assert.deepEqual(result.automationLanes.map(({ points }) => points.at(-1)?.position), [34, 34]);
});
