/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { validateSoundscaperProject } from '../src/soundscaper/editor-project-validation.ts';
import { createSoundscaperProjectRuntimeSelection } from '../src/soundscaper/editor-project-runtime-selection.ts';
import { createMemoryFfmpeg } from './helpers/audio-editor-controller-fixtures.js';
import { clipboardProject, createClipboardCustody } from './helpers/clipboard-source-custody.ts';
import { COPY, createAudioEditorController, createMemoryEngine, createProjectStore } from './helpers/audio-editor-controller-harness.js';

for (const mode of ['all', 'track', 'long', 'extend', 'right'] as const) test(`NP009: ${mode} selection includes unflattened recorded takes for Copy and Paste`, async context => {
	const startSample = mode === 'long' ? 2_000_000 : 9600, endSample = startSample + 4800;
	type Options = NonNullable<Parameters<typeof createAudioEditorController>[1]>;
	const runtime = createSoundscaperProjectRuntimeSelection();
	const engine = createMemoryEngine();
	const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: context.name });
	const source = createAudioSource({ id: 'recorded', frameCount: 4800, sampleRate: 48_000, channelCount: 1 });
	const writer = await store.beginSourceWrite(source.storageKey, source); await writer.write([new Float32Array(4800).fill(.25)]); await writer.commit();
	const controller = createAudioEditorController(null, { headless: true, locale: 'en', copy: COPY,
		projectRuntime: runtime, sessionController: runtime.createSessionController(), store,
		engine: engine as unknown as Options['engine'], ffmpeg: createMemoryFfmpeg() as unknown as Options['ffmpeg'] });
	context.after(async () => { await controller.dispose(); }); await controller.ready;
	await controller.actions.project.open(createSoundscaperProject({ id: 'recording', sources: [source], tracks: [createAudioTrack({ id: 'voice', clipIds: [] })],
		sequences: [{ id: 'main', trackIds: ['voice'] }], primarySequenceId: 'main',
		takeGroups: [{ id: 'group', sequenceId: 'main', trackId: 'voice', startSample, endSample,
			laneOrder: ['lane'], lanes: [{ id: 'lane' }], takes: [{ id: 'take', laneId: 'lane', sourceId: source.id, startSample, endSample, sourceStartSample: 0 }],
			compRegions: [{ id: 'region', takeId: 'take', startSample, endSample }] }] }));
	controller.actions.timeline.selectTrack('voice');
	if (mode === 'track') controller.actions.timeline.selectTrackStartToEnd();
	else if (mode === 'extend') controller.actions.timeline.extendSelectionToProjectEnd();
	else if (mode === 'right') {
		engine.seek(endSample);
		controller.actions.timeline.selectRightOfPlayback();
	}
	else controller.actions.timeline.selectAll();
	assert.deepEqual([controller.project?.selection.startFrame, controller.project?.selection.endFrame], [mode === 'track' ? startSample : 0, endSample],
		'Select All must reach recorded take content even before it has ordinary clips');
	controller.actions.edit.copy();
	await controller.actions.project.create({ title: 'Destination' });
	await controller.actions.edit.paste();
	const pasted: unknown = controller.project; assert.ok(validateSoundscaperProject(pasted));
	assert.equal(pasted.takeGroups.length, 1);
	assert.equal(pasted.takeGroups[0]?.takes[0]?.sourceId, source.id);
});


test('partial-track selections use the playhead inside an unflattened take', async context => {
	const { controller, open } = await createClipboardCustody(context);
	const startSample = 14_400, endSample = 19_200, cursorSample = 16_807;
	const frameCount = 4_800, sampleRate = 48_000;
	const project = createSoundscaperProject({ id: 'take-cursor-menu', sampleRate,
		sources: [{ id: 'pcm', kind: 'audio', storageKey: 'pcm', sampleRate, frameCount, channelCount: 1 }],
		tracks: [{ id: 'voice', type: 'audio', clipIds: [] }, { id: 'guide', type: 'audio', clipIds: ['ordinary'] }],
		clips: [{ id: 'ordinary', sourceId: 'pcm', timelineStartFrame: 0, sourceStartFrame: 0, durationFrames: frameCount }],
		sequences: [{ id: 'main', trackIds: ['voice', 'guide'] }], primarySequenceId: 'main',
		takeGroups: [{ id: 'takes', sequenceId: 'main', trackId: 'voice', startSample, endSample,
			laneOrder: ['lane'], lanes: [{ id: 'lane' }],
			takes: [{ id: 'take', laneId: 'lane', sourceId: 'pcm', startSample, endSample, sourceStartSample: 0 }],
			compRegions: [{ id: 'comp', takeId: 'take', startSample, endSample }] }],
	});
	await open(project, new Map([['pcm', [new Float32Array(frameCount)]]]));
	const { timeline, transport } = controller.actions;
	timeline.selectTrack('voice');
	const trackIds = ['voice'];
	const frequencyRange = { minimumFrequency: 100, maximumFrequency: 400 };
	timeline.setExactSelection(startSample, endSample, { trackIds, frequencyRange });
	assert.equal(transport.seek(cursorSample), cursorSample);
	for (const [command, bounds] of [
		['selectTrackStartToCursor', [startSample, cursorSample]],
		['selectCursorToTrackEnd', [cursorSample, endSample]],
	] as const) {
		timeline[command]();
		const { selection } = clipboardProject(controller.project);
		assert.deepEqual([selection.startFrame, selection.endFrame], bounds);
		assert.deepEqual(selection.trackIds, trackIds);
		assert.deepEqual(selection.frequencyRange, frequencyRange);
		assert.equal(controller.getTelemetrySnapshot().positionFrame, cursorSample);
	}
});
