/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

void test('adding a timeline marker keeps the existing order of folder and ordinary Mixer Groups', async context => {
	const { controller, open, render, store } = await audioRenderCustody(context);
	const sampleRate = 48_000;
	const frames = 128;
	const voice = createAudioSource({ id: 'dialogue-recording', sampleRate, frameCount: frames, channelCount: 1 });
	const guide = createAudioSource({ id: 'guide-recording', sampleRate, frameCount: frames, channelCount: 1 });
	const dialogue = createAudioClip({ id: 'dialogue-clip', sourceId: voice.id, durationFrames: frames });
	const reference = createAudioClip({ id: 'reference-clip', sourceId: guide.id, timelineStartFrame: frames, durationFrames: frames });
	const dialogueTrack = createAudioTrack({ id: 'dialogue', clipIds: [dialogue.id] });
	const guideTrack = createAudioTrack({ id: 'guide', clipIds: [reference.id] });
	const original = createSoundscaperProject({ id: 'marker-mixer-order', sampleRate,
		sources: [voice, guide], clips: [dialogue, reference], tracks: [dialogueTrack, guideTrack] });
	const sequenceId = original.primarySequenceId;
	assert.ok(sequenceId);
	const folderId = 'programme-folder';
	const userGroup = 'reference-group';
	const foldered = applySoundscaperProjectCommand(original, { type: 'batch', commands: [
		{ type: 'track-folder/add', sequenceId, folder: { id: folderId, name: 'Programme' } },
		{ type: 'track-node/move', sequenceId, nodeId: dialogueTrack.id, parentFolderId: folderId, index: 0 },
	] });
	const voicePcm = createFixtureSamples(frames, (frame) => frame === 0 ? -0 : 0.375);
	const guidePcm = createFixtureSamples(frames, (frame) => frame === 0 ? -0 : -0.5);
	await open(foldered, new Map([[voice.id, [voicePcm]], [guide.id, [guidePcm]]]));
	assert.equal(controller.actions.mixer.addBus('group', { id: userGroup, name: 'Guide group' }), userGroup);
	await controller.actions.mixer.setRoute(guideTrack.id, { groupId: userGroup });
	const guideRoute = clipboardProject(controller.project).mixer.edges.find(({ source, destination }) => (
		source.kind === 'track' && source.id === guideTrack.id && destination.kind === 'mixer-node' && destination.id === userGroup
	));
	assert.ok(guideRoute);
	await controller.actions.edit.commit({ type: 'automation-lane/set', laneId: 'guide-lane', expected: null,
		lane: { id: 'guide-lane', address: { kind: 'edge', edgeId: guideRoute.id, parameterId: 'level' },
			timebase: 'absolute-samples', points: [{ id: 'guide-level', position: frames, value: 0.75 }], segments: [] } });
	const before = clipboardProject(controller.project);
	assert.deepEqual(before.mixer.groups.map(({ id }) => id), [folderId, userGroup]);
	assert.equal(before.automationLanes.length, 1);
	const pcm = await render(frames * 2);
	assert.ok(pcm[0]![frames / 2]! > 0);
	assert.ok(pcm[0]![frames + frames / 2]! < 0);

	const set = Map.prototype.set;
	let channelWidthEntries = 0;
	const observe = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, id: unknown, value: unknown) {
		if ((id === dialogueTrack.id || id === guideTrack.id) && typeof value === 'number'
			&& new Error().stack?.includes('at reconcileGraphAfterInheritedCommand')) ++channelWidthEntries;
		return set.call(this, id, value);
	});
	try {
		assert.equal(controller.actions.timelineAnnotations.createMarkerAtPlayhead({ id: 'handoff', name: 'Dialogue cue',
			positionFrame: frames / 2 }), 'handoff');
	} finally { observe.mock.restore(); }
	context.diagnostic(`${String(channelWidthEntries)} track channel widths recomputed while adding a timeline marker`);
	const marked = clipboardProject(controller.project);
	assert.deepEqual(marked.timelineAnnotations, [{ id: 'handoff', name: 'Dialogue cue', kind: 'marker', anchor: 'sample',
		positionFrame: frames / 2, sequenceId, batchId: null, color: 'auto', opaqueExtensions: {} }]);
	assert.deepEqual(marked.mixer.groups.map(({ id }) => id), [folderId, userGroup]);
	assert.deepEqual(marked.mixer, before.mixer);
	assert.deepEqual(marked.automationLanes, before.automationLanes);
	assert.equal(channelWidthEntries, 0);
	assert.deepEqual(marked.clips, before.clips);
	assertPcmChannelsEqual(await render(frames * 2), pcm, 'the mix after adding a marker');
	assertPcmChannelsEqual(await readCustodyPcm(store, voice), [voicePcm], 'unchanged dialogue PCM');
	assertPcmChannelsEqual(await readCustodyPcm(store, guide), [guidePcm], 'unchanged guide PCM');
	await controller.actions.edit.undo();
	assert.deepEqual(clipboardProject(controller.project).timelineAnnotations, before.timelineAnnotations);
	assert.deepEqual(clipboardProject(controller.project).mixer, before.mixer);
	await controller.actions.edit.redo();
	assert.deepEqual(clipboardProject(controller.project).timelineAnnotations, marked.timelineAnnotations);
	assert.deepEqual(clipboardProject(controller.project).mixer, before.mixer);

	await controller.actions.trackFolders.rename(folderId, 'Dialogue');
	assert.equal(clipboardProject(controller.project).mixer.groups.find(({ id }) => id === folderId)?.name, 'Dialogue');
});
