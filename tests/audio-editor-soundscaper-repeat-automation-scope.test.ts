/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;
const FRAMES = 1_024;
const SUFFIX_START = 4_096;
const PCM = createFixtureSamples(FRAMES, (frame) => (frame % 23 + 1) / 128);
const GUIDE_PCM = createFixtureSamples(64, (frame) => frame === 0 ? -0 : (frame % 11 - 5) / 32);

for (const selectedTracks of [1, 2]) {
	const scope = selectedTracks === 1 ? 'one track' : 'two tracks';
	void test(`Scape Repeat only resolves its range replacements when editing ${scope}`, async context => {
		const fixture = await audioRenderCustody(context);
		const { controller, store } = fixture;
		const guideSource = createAudioSource({ id: 'guide-recording', sampleRate: SAMPLE_RATE, frameCount: GUIDE_PCM.length, channelCount: 1 });
		const guides = createFixtureArray(64, (index) => createAudioClip({
			id: `guide-${String(index)}`, sourceId: guideSource.id, anchor: 'musical',
			musicalStartBeat: { num: index + 16, den: 8 }, durationFrames: guideSource.frameCount,
		}));
		const guideTrack = createAudioTrack({ id: 'guides', clipIds: guides.map(({ id }) => id) });
		const voices = ['lead', 'harmony'].map((id, index) => {
			const source = createAudioSource({ id: `${id}-pcm`, sampleRate: SAMPLE_RATE, frameCount: FRAMES, channelCount: 1 });
			const phrase = createAudioClip({ id: `${id}-phrase`, sourceId: source.id, durationFrames: FRAMES });
			const suffix = createAudioClip({ id: `${id}-suffix`, sourceId: source.id, timelineStartFrame: SUFFIX_START, durationFrames: FRAMES });
			return { source, phrase, suffix, track: createAudioTrack({ id, clipIds: [phrase.id, suffix.id] }),
				pcm: index === 0 ? PCM : PCM.map(sample => -sample * 0.5) };
		});
		const project = createSoundscaperProject({ id: `repeat-automation-${String(selectedTracks)}`, sampleRate: SAMPLE_RATE,
			sources: [...voices.map(({ source }) => source), guideSource],
			clips: [...voices.flatMap(({ phrase, suffix }) => [phrase, suffix]), ...guides],
			tracks: [...voices.map(({ track }) => track), guideTrack],
			automationLanes: [
				...voices.map(({ track }) => ({ id: `${track.id}-gain`, timebase: 'absolute-samples',
					address: { kind: 'strip', strip: { kind: 'track', id: track.id }, parameterId: 'gain' },
					points: [{ id: `${track.id}-first`, position: 0, value: 1 }, { id: `${track.id}-later`, position: SUFFIX_START, value: 0.25 }],
					segments: [{ kind: 'linear' }],
				})),
				{ id: 'master-gain', timebase: 'absolute-samples', address: { kind: 'strip', strip: { kind: 'master' }, parameterId: 'gain' },
					points: [{ id: 'master-later', position: SUFFIX_START, value: 0.75 }], segments: [] },
				{ id: 'guide-gain', timebase: 'absolute-samples', address: { kind: 'strip', strip: { kind: 'track', id: guideTrack.id }, parameterId: 'gain' },
					points: [{ id: 'guide-later', position: SUFFIX_START, value: 0.5 }], segments: [] },
			],
		});
		await fixture.open(project, new Map([[guideSource.id, [GUIDE_PCM]], ...voices.map(({ source, pcm }) => [source.id, [pcm]] as const)]));
		const selected = new Set(voices.slice(0, selectedTracks).map(({ track }) => track.id));
		await controller.actions.timeline.setExactSelection(0, FRAMES, { trackIds: [...selected] });
		const opening = clipboardProject(controller.project);
		const freeze = Object.freeze;
		let unrelatedProjections = 0;
		const projectedIds = new Set<string>();
		const measured = context.mock.method(Object, 'freeze', (value: unknown) => {
			if (value && typeof value === 'object' && 'coordinateDomain' in value && value.coordinateDomain === 'resolved-samples'
				&& 'id' in value && typeof value.id === 'string') {
				const stack = new Error().stack ?? '';
				if (stack.includes('at planAutomationEdits') || stack.includes('at preserveGlobalAutomationAfterReplacementBatch')) {
					if (value.id.startsWith('guide-')) unrelatedProjections++;
					else projectedIds.add(value.id);
				}
			}
			return freeze(value);
		});
		try { await controller.actions.effects.applySelection({ type: 'audacity-repeat', params: { count: 1 } }); }
		finally { measured.mock.restore(); }
		const result = clipboardProject(controller.project);
		assert.equal(result.revision, opening.revision + 1);
		assert.deepEqual(result.clips.filter(clip => clip.sourceId === guideSource.id), opening.clips.filter(clip => clip.sourceId === guideSource.id));
		assert.deepEqual(result.automationLanes.filter(lane => lane.id === 'guide-gain' || lane.id === 'master-gain'),
			opening.automationLanes.filter(lane => lane.id === 'guide-gain' || lane.id === 'master-gain'));
		const replacements = new Set<string>();
		for (const voice of voices) {
			const changed = selected.has(voice.track.id);
			const expected = changed ? SUFFIX_START + FRAMES : SUFFIX_START;
			const track = result.tracks.find(track => track.id === voice.track.id);
			assert.ok(track?.type === 'audio');
			const phrase = result.clips.find(clip => clip.id === track.clipIds[0]);
			assert.ok(phrase?.kind === 'audio');
			assert.deepEqual([phrase.timelineStartFrame, phrase.durationFrames], [0, changed ? FRAMES * 2 : FRAMES]);
			assert.equal(result.clips.find(clip => clip.id === voice.suffix.id)?.timelineStartFrame, expected);
			assert.equal(result.automationLanes.find(lane => lane.id === `${voice.track.id}-gain`)
				?.points.find(point => point.id === `${voice.track.id}-later`)?.position, expected);
			const retainedSource = result.sources.find(source => source.id === phrase.sourceId);
			assert.ok(retainedSource?.kind === 'audio');
			const expectedPcm = changed ? Float32Array.from([...voice.pcm, ...voice.pcm]) : voice.pcm;
			assertPcmChannelsEqual(await readCustodyPcm(store, retainedSource), [expectedPcm], `${voice.track.id} phrase PCM`);
			if (changed) replacements.add(phrase.id);
		}
		assertPcmChannelsEqual(await readCustodyPcm(store, guideSource), [GUIDE_PCM], 'unrelated guide PCM');
		await controller.actions.edit.undo();
		assert.deepEqual(clipboardProject(controller.project).clips, opening.clips);
		assert.deepEqual(clipboardProject(controller.project).automationLanes, opening.automationLanes);
		await controller.actions.edit.redo();
		assert.deepEqual(clipboardProject(controller.project).clips, result.clips);
		assert.deepEqual(clipboardProject(controller.project).automationLanes, result.automationLanes);
		assert.equal(unrelatedProjections, 0, 'replacement automation should skip the unrelated musical guide clips');
		assert.deepEqual(projectedIds, replacements);
	});
}
