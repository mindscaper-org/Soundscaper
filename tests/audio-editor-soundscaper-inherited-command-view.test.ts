/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioSource, createVideoClip, createVideoSource, createVideoTrack } from '../src/common/editor/project-media-factory.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import {
	createSoundscaperProjectHistory,
	executeSoundscaperProjectCommand,
	undoSoundscaperProjectCommand,
} from '../src/soundscaper/editor-project-history.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

const NOW = '2026-08-14T11:00:00.000Z';
const LATER = '2026-08-14T11:01:00.000Z';

test('a Soundscaper selection edit shares the admitted command view with its draft', context => {
	const timelineAnnotations = Array.from({ length: 64 }, (_, positionFrame) => ({
		id: `marker-${positionFrame}`, name: `Marker ${positionFrame}`, kind: 'marker', anchor: 'sample',
		sequenceId: 'main-sequence', positionFrame, color: 'auto', batchId: null, opaqueExtensions: {},
	}));
	const project = createSoundscaperProject({ title: 'Before', now: NOW, timelineAnnotations });
	const history = createSoundscaperProjectHistory(project);
	const freeze = Object.freeze;
	let projectedMarkers = 0;
	context.mock.method(Object, 'freeze', (value: unknown) => {
		if (value !== null && typeof value === 'object' && 'kind' in value && value.kind === 'marker'
			&& 'coordinateDomain' in value && value.coordinateDomain === 'resolved-samples') projectedMarkers++;
		return freeze(value);
	});
	const updated = executeSoundscaperProjectCommand(history, { type: 'selection/set', startFrame: 0, endFrame: 20 }, { now: LATER });
	assert.equal(projectedMarkers, timelineAnnotations.length);
	assert.equal(updated.present.selection.endFrame, 20);
	assert.deepEqual(updated.present.timelineAnnotations, project.timelineAnnotations);
	assert.deepEqual(undoSoundscaperProjectCommand(updated).present.selection, history.present.selection);
	const batch = executeSoundscaperProjectCommand(updated, { type: 'batch', commands: [
		{ type: 'tempo/set', bpm: 60 },
		{ type: 'project/rename', title: 'After tempo change' },
	] }, { now: LATER });
	assert.equal(batch.present.title, 'After tempo change');
	assert.deepEqual(batch.present.tempoMap.events[0]!.bpm, { num: 60, den: 1 });
	assert.equal(batch.present.revision, updated.present.revision + 1);
});

test('Soundscaper history dispatches its retained title command snapshot', context => {
	const history = createSoundscaperProjectHistory(createSoundscaperProject({ title: 'Before', now: NOW }));
	const command = { type: 'project/rename', title: 'Single snapshot' };
	const inspectedCommands = new Set<object>();
	const getPrototypeOf = Object.getPrototypeOf;
	context.mock.method(Object, 'getPrototypeOf', (value: object) => {
		if (value !== null && typeof value === 'object' && 'type' in value && value.type === command.type && 'title' in value && value.title === command.title) inspectedCommands.add(value);
		return getPrototypeOf(value) as object | null;
	});
	const edited = executeSoundscaperProjectCommand(history, command, { now: LATER });
	assert.equal(inspectedCommands.size, 2);
	assert.ok(inspectedCommands.has(command));
	assert.ok(inspectedCommands.has(edited.undoStack[0]!.command));
	assert.equal(edited.present.title, 'Single snapshot');
	command.title = 'Caller changed';
	assert.deepEqual(edited.undoStack[0]?.command, { type: 'project/rename', title: 'Single snapshot' });
	const invalidHistory = { ...history, present: { ...history.present, schemaVersion: 99 } };
	assert.throws(() => executeSoundscaperProjectCommand(invalidHistory, command), /exact Soundscaper project schema identity/u);
});

test('Soundscaper validates the published title draft without revalidating its intermediate copy', context => {
	const project = createSoundscaperProject({ id: 'checked-title-project', title: 'Before', now: NOW });
	const inspected = new Set<object>();
	const ownKeys = Reflect.ownKeys;
	context.mock.method(Reflect, 'ownKeys', (value: object) => {
		if ('id' in value && value.id === project.id && 'title' in value && value.title === 'After'
			&& 'sources' in value && 'mixer' in value) inspected.add(value);
		return ownKeys(value);
	});
	const edited = applySoundscaperProjectCommand(project, { type: 'project/rename', title: 'After' }, { now: LATER });
	assert.equal(edited.title, 'After');
	assert.equal(inspected.size, 1);
	assert.ok(inspected.has(edited));
	assert.deepEqual(edited.mixer, project.mixer);
	assert.equal(project.title, 'Before');
});

test('renaming through history detaches the successor and Undo with two inventory copies', context => {
	const audio = Array.from({ length: 511 }, (_, index) => createAudioSource({ id: `source-${index}`,
		storageKey: `source-${index}`, mimeType: 'audio/wav', frameCount: 48_000,
		channelCount: 1, sampleRate: 48_000, originalSampleRate: 48_000, chunkFrames: 65_536 }));
	const rate = { num: 30, den: 1 };
	const video = createVideoSource({ id: 'camera', frameCount: 48_000, sampleRate: 48_000,
		width: 96, height: 54, frameRate: rate, sourceFrameCount: 30, videoCodec: 'vp8',
		timingDecision: { mode: 'conform-cfr-at-ingest', rate } }, 48_000);
	const sequence = { id: 'main-sequence', rate };
	const clip = createVideoClip({ id: 'clip', sourceId: video.id, sequenceId: sequence.id,
		sequenceStartFrame: 0, sequenceFrameCount: 30, sourceInFrame: 0, sourceFrameCount: 30,
	}, { projectSampleRate: 48_000, sequence, source: video });
	const sources = [...audio, video];
	const history = createSoundscaperProjectHistory(createSoundscaperProject({ title: 'Before', now: NOW, sources,
		clips: [clip], tracks: [createVideoTrack({ id: 'picture', clipIds: [clip.id] })],
		sequences: [{ ...sequence, trackIds: ['picture'] }],
		timelineAnnotations: [{ id: 'cue', sequenceId: sequence.id, kind: 'marker', anchor: 'musical',
			positionBeat: { num: 1, den: 1 }, name: 'Cue', color: 'auto', batchId: null, opaqueExtensions: {} }],
	}));
	const command = { type: 'project/rename', title: 'After' } as const;
	const expected = applySoundscaperProjectCommand(history.present, command, { now: LATER });
	const clone = structuredClone;
	let inventories = 0;
	context.mock.method(globalThis, 'structuredClone', (value: unknown, options?: StructuredSerializeOptions) => {
		if (value !== null && typeof value === 'object' && 'sources' in value
			&& Array.isArray(value.sources) && value.sources.length === sources.length) inventories++;
		return clone(value, options);
	});
	const renamed = executeSoundscaperProjectCommand(history, command, { now: LATER });
	assert.equal(inventories, 2);
	assert.deepEqual(renamed.present, expected);
	const retained = renamed.undoStack[0]!.project.sources;
	assert.notEqual(renamed.present.sources, history.present.sources);
	assert.notEqual(renamed.present.sources[0], history.present.sources[0]);
	assert.notEqual(renamed.present.sources[0], retained[0]);
	assert.notEqual(retained[0], history.present.sources[0]);
});
