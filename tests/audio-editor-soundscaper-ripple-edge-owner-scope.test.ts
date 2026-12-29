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

const RATE = 48_000;
const LENGTH = 96;
const LATER_START = 512;
const GUIDE_START = 768;
const SCRATCH_TRACK_COUNT = 96;

for (const ripple of [false, true]) {
	void test(`deleting a clip indexes only mixer edges with automation (track ripple ${String(ripple)})`, async context => {
		const { controller, open, render, store } = await audioRenderCustody(context);
		const dialogue = createAudioSource({ id: 'dialogue-source', sampleRate: RATE, frameCount: LENGTH, channelCount: 1 });
		const guide = createAudioSource({ id: 'guide-source', sampleRate: RATE, frameCount: LENGTH, channelCount: 1 });
		const first = createAudioClip({ id: 'removed-clip', sourceId: dialogue.id, timelineStartFrame: 32, durationFrames: LENGTH });
		const later = createAudioClip({ id: 'later-dialogue', sourceId: dialogue.id, timelineStartFrame: LATER_START, durationFrames: LENGTH });
		const cue = createAudioClip({ id: 'guide-clip', sourceId: guide.id, timelineStartFrame: GUIDE_START, durationFrames: LENGTH });
		const tracks = [createAudioTrack({ id: 'dialogue', clipIds: [first.id, later.id] }), createAudioTrack({ id: 'guide', clipIds: [cue.id] }),
			...createFixtureArray(SCRATCH_TRACK_COUNT, (index) => createAudioTrack({ id: `scratch-track-${String(index)}` }))];
		const original = createSoundscaperProject({ id: 'ripple-edge-owners', sampleRate: RATE,
			sources: [dialogue, guide], clips: [first, later, cue], tracks });
		const edgeFor = (id: string) => {
			const edge = original.mixer.edges.find(({ source }) => id === 'master' ? source.kind === 'master'
				: source.kind === 'track' && source.id === id);
			assert.ok(edge);
			return edge.id;
		};
		const project = createSoundscaperProject({ ...original, automationLanes: ([
			['dialogue', LATER_START, 0.25], ['guide', GUIDE_START, 0.5], ['master', LATER_START, 1],
		] as const).map(([id, position, value]) => ({ id: `${id}-level`, timebase: 'absolute-samples',
			address: { kind: 'edge', edgeId: edgeFor(id), parameterId: 'level' },
			points: [{ id: `${id}-before`, position: 0, value: 1 }, { id: `${id}-later`, position, value }],
			segments: [{ kind: 'hold' }],
		})) });
		const dialoguePcm = createFixtureSamples(LENGTH, (index) => index === 5 ? -0 : (9 + index % 17) / 32);
		const guidePcm = createFixtureSamples(LENGTH, (index) => index === 5 ? -0 : (index % 17 - 8) / 32);
		await open(project, new Map([[dialogue.id, [dialoguePcm]], [guide.id, [guidePcm]]]));
		controller.actions.timeline.selectClip(first.id);
		const opening = clipboardProject(controller.project);
		const renderFrames = GUIDE_START + LENGTH;
		const before = await render(renderFrames);
		assert.ok(before[0]![LATER_START]! > 0);
		const scratchEdges = new Set(original.mixer.edges.flatMap(edge => edge.source.kind === 'track'
			&& edge.source.id.startsWith('scratch-track-') ? [edge.id] : []));
		assert.equal(scratchEdges.size, SCRATCH_TRACK_COUNT);
		const set = Map.prototype.set;
		let unrelatedEdges = 0;
		const observed = context.mock.method(Map.prototype, 'set', function observeRippleOwners(this: Map<unknown, unknown>, key: unknown, value: unknown) {
			if (typeof key === 'string' && scratchEdges.has(key)
				&& new Error().stack?.includes('at preserveAutomationLanesAfterInheritedCommand')) unrelatedEdges++;
			return set.call(this, key, value);
		});
		try {
			if (ripple) controller.actions.edit.deletePerTrackRipple();
			else controller.actions.edit.deleteLeaveGap();
		} finally { observed.mock.restore(); }
		const edited = clipboardProject(controller.project);
		const start = ripple ? LATER_START - LENGTH : LATER_START;
		assert.deepEqual(edited.clips, [{ ...later, timelineStartFrame: start }, cue]);
		const edgeLane = edited.automationLanes.find(({ id }) => id === 'dialogue-level');
		assert.deepEqual(edgeLane?.points.find(({ id }) => id === 'dialogue-later'), { id: 'dialogue-later', position: start, value: 0.25 });
		assert.deepEqual(edited.automationLanes.filter(({ id }) => id !== 'dialogue-level'), opening.automationLanes.filter(({ id }) => id !== 'dialogue-level'));
		assert.deepEqual(edited.mixer, opening.mixer);
		const played = await render(renderFrames);
		assertPcmChannelsEqual(played.map(channel => channel.subarray(start, start + LENGTH)),
			before.map(channel => channel.subarray(LATER_START, LATER_START + LENGTH)), 'overlaid route automation stays with the dialogue');
		assertPcmChannelsEqual(played.map(channel => channel.subarray(GUIDE_START)), before.map(channel => channel.subarray(GUIDE_START)), 'unchanged guide mix');
		assertPcmChannelsEqual(await readCustodyPcm(store, dialogue), [dialoguePcm], 'stored dialogue PCM');
		assertPcmChannelsEqual(await readCustodyPcm(store, guide), [guidePcm], 'stored guide PCM');
		await controller.actions.edit.undo();
		assert.deepEqual(clipboardProject(controller.project).automationLanes, opening.automationLanes);
		await controller.actions.edit.redo();
		assert.deepEqual(clipboardProject(controller.project).automationLanes, edited.automationLanes);
		context.diagnostic(`${String(unrelatedEdges)} unrelated track edge owner index entries`);
		assert.equal(unrelatedEdges, 0);
	});
}
