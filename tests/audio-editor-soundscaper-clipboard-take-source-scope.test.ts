/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createClipboardDescriptor } from '../src/common/editor/commands.js';
import { createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperProjectRuntimeSelection } from '../src/soundscaper/editor-project-runtime-selection.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const RATE = 48_000;
const WINDOW = 64;
const COUNT = 32;
const DESTINATION = 4_096;

void test('Copy of reopened take comps reuses the admitted take rows to verify source custody', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, store } = fixture;
	const voice = createAudioTrack({ id: 'voice' });
	const destination = createAudioTrack({ id: 'paste-destination' });
	const sources = ['take-a', 'take-b'].map(id => createAudioSource({ id, sampleRate: RATE, channelCount: 1, frameCount: 128 }));
	const takeGroups = createFixtureArray(COUNT, (index) => {
		const id = `comp-${String(index)}`;
		const lanes = [`${id}-a`, `${id}-b`];
		const startSample = index * WINDOW;
		const endSample = startSample + WINDOW;
		const takes = lanes.map((laneId, laneIndex) => ({ id: `${laneId}-take`, laneId, sourceId: sources[laneIndex]!.id,
			startSample, endSample, sourceStartSample: index + laneIndex }));
		return { id, sequenceId: 'main-sequence', trackId: voice.id, startSample, endSample,
			laneOrder: lanes, lanes: lanes.map(laneId => ({ id: laneId })), takes,
			compRegions: [{ id: `${id}-region`, takeId: takes[1]!.id, startSample, endSample }],
		};
	});
	const project = createSoundscaperProject({ id: 'take-clipboard-source-scope', sampleRate: RATE,
		sources, tracks: [voice, destination], takeGroups });
	const pcm = sources.map((_source, index) => createFixtureSamples(128, (frame) =>
		frame === 0 ? -0 : (frame % 23 + index + 1) / 64));
	await fixture.open(project, new Map(sources.map(({ id }, index) => [id, [pcm[index]!] as const])));
	await controller.actions.timeline.setExactSelection(0, COUNT * WINDOW, { trackIds: [voice.id], clipIds: [] });
	const freeze = Object.freeze;
	let repeatedGroups = 0;
	const observation = context.mock.method(Object, 'freeze', (value: unknown) => {
		if (value && typeof value === 'object' && 'key' in value && typeof value.key === 'string'
			&& value.key.startsWith('comp-') && 'compRegions' in value) {
			const stack = new Error().stack;
			if (stack?.includes('at collectAdmittedClipboardMediaSourceIdsCore')
				&& stack.includes('prepareEditClipboardDescriptor')) repeatedGroups++;
		}
		return freeze(value);
	});
	try { await controller.actions.edit.copy(); }
	finally { observation.mock.restore(); }
	assert.equal(controller.getSnapshot().history.hasClipboard, true);
	await controller.actions.timeline.selectTrack(destination.id);
	await controller.actions.timeline.setExactSelection(DESTINATION, DESTINATION, { trackIds: [destination.id], clipIds: [] });
	await controller.actions.transport.seek(DESTINATION);
	await controller.actions.edit.pasteOverlap();
	const edited = clipboardProject(controller.project);
	const pasted = edited.takeGroups.filter(({ trackId }) => trackId === destination.id);
	assert.equal(pasted.length, COUNT, JSON.stringify(controller.getSnapshot().status));
	for (const [index, group] of pasted.entries()) {
		const original = takeGroups[index]!;
		assert.ok(group.id !== original.id);
		assert.deepEqual(group.takes.map(take => [take.sourceId, take.startSample, take.endSample, take.sourceStartSample]),
			original.takes.map(take => [take.sourceId, DESTINATION + take.startSample, DESTINATION + take.endSample, take.sourceStartSample]));
		assert.deepEqual(group.compRegions.map(region => [region.takeId, region.startSample, region.endSample]),
			[[group.takes[1]!.id, DESTINATION + original.startSample, DESTINATION + original.endSample]]);
	}
	await controller.actions.edit.undo();
	assert.deepEqual(clipboardProject(controller.project).takeGroups, project.takeGroups);
	await controller.actions.edit.redo();
	assert.deepEqual(clipboardProject(controller.project).takeGroups, edited.takeGroups);
	for (const [index, source] of sources.entries()) assertPcmChannelsEqual(await readCustodyPcm(store, source), [pcm[index]!], 'exact source PCM');

	const descriptor = createClipboardDescriptor(project, { startFrame: 0, endFrame: COUNT * WINDOW, trackIds: [voice.id] });
	const missingTake = createSoundscaperProject({ id: 'missing-take', sources: [sources[0]!] });
	assert.throws(() => createSoundscaperProjectRuntimeSelection().prepareEditClipboardDescriptor(missingTake, descriptor),
		/Clipboard source take-b is missing/u);
	assert.equal(repeatedGroups, 0, 'source custody needs the admitted take rows only once');
});
