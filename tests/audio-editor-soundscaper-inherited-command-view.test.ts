/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioSource, createVideoClip, createVideoSource, createVideoTrack } from '../src/common/editor/project-media-factory.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { applySoundscaperProjectFoundationCommand } from '../src/soundscaper/editor-project-command-foundation.ts';
import {
	createSoundscaperProjectHistory,
	executeSoundscaperProjectCommand,
	redoSoundscaperProjectCommand,
	undoSoundscaperProjectCommand,
} from '../src/soundscaper/editor-project-history.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';
import { isObjectValue } from '../src/common/foundation/object-value.ts';

const NOW = '2026-08-14T11:00:00.000Z';
const LATER = '2026-08-14T11:01:00.000Z';

test('a Soundscaper selection edit shares the admitted command view with its draft', context => {
	const timelineAnnotations = createFixtureArray(64, (positionFrame) => ({
		id: `marker-${positionFrame}`, name: `Marker ${positionFrame}`, kind: 'marker', anchor: 'sample',
		sequenceId: 'main-sequence', positionFrame, color: 'auto', batchId: null, opaqueExtensions: {},
	}));
	const project = createSoundscaperProject({ title: 'Before', now: NOW, timelineAnnotations });
	const history = createSoundscaperProjectHistory(project);
	const freeze = Object.freeze;
	let projectedMarkers = 0;
	context.mock.method(Object, 'freeze', (value: unknown) => {
		if (isObjectValue(value) && 'kind' in value && value.kind === 'marker'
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
		if (isObjectValue(value) && 'type' in value && value.type === command.type && 'title' in value && value.title === command.title) inspectedCommands.add(value);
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

test('ordinary Soundscaper history edits reuse the admitted document and command', context => {
	const project = createSoundscaperProject({ title: 'Mixed history', now: NOW });
	const history = createSoundscaperProjectHistory(project);
	const command = { type: 'selection/set', startFrame: 3, endFrame: 27 } as const;
	const before = new Set<object>();
	const getPrototypeOf = Object.getPrototypeOf;
	const ownKeys = Reflect.ownKeys;
	let presentInspections = 0;
	context.mock.method(Object, 'getPrototypeOf', (value: object) => {
		if (value && typeof value === 'object' && 'type' in value && value.type === command.type
			&& 'endFrame' in value && value.endFrame === command.endFrame) before.add(value);
		return getPrototypeOf(value) as object | null;
	});
	context.mock.method(Reflect, 'ownKeys', (value: object) => {
		if (value === history.present) presentInspections++;
		return ownKeys(value);
	});
	const edited = executeSoundscaperProjectCommand(history, command, { now: LATER });
	assert.equal(before.size, 2);
	assert.ok(before.has(command));
	assert.ok(before.has(edited.undoStack[0]!.command));
	assert.equal(presentInspections, 2);
	assert.equal(edited.present.selection.endFrame, 27);
	assert.equal(edited.present.revision, history.present.revision + 1);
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
	const clone = structuredClone;
	let copies = 0;
	context.mock.method(globalThis, 'structuredClone', (value: unknown, options?: StructuredSerializeOptions) => {
		if (value && typeof value === 'object' && 'id' in value && value.id === project.id && 'sources' in value) copies++;
		return clone(value, options);
	});
	const edited = applySoundscaperProjectCommand(project, { type: 'project/rename', title: ' After ' }, { now: LATER });
	assert.equal(copies, 1);
	assert.equal(edited.title, 'After');
	assert.equal(inspected.size, 1);
	assert.ok(inspected.has(edited));
	assert.deepEqual(edited.mixer, project.mixer);
	assert.notEqual(edited.mixer, project.mixer);
	assert.equal(edited.revision, project.revision + 1);
	assert.equal(edited.updatedAt, LATER);
	assert.equal(project.title, 'Before');
	assert.strictEqual(applySoundscaperProjectCommand(project, { type: 'project/rename', title: ' Before ' }), project);
	assert.throws(() => applySoundscaperProjectCommand(project, { type: 'project/rename', title: '  ' }), /title is required/u);
});

test('renaming through history detaches the successor and Undo with two inventory copies', context => {
	const audio = createFixtureArray(511, (index) => createAudioSource({ id: `source-${index}`,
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
	const expected = applySoundscaperProjectFoundationCommand(history.present, command, { now: LATER });
	const clone = structuredClone;
	let inventories = 0;
	context.mock.method(globalThis, 'structuredClone', (value: unknown, options?: StructuredSerializeOptions) => {
		if (isObjectValue(value) && 'sources' in value
			&& Array.isArray(value.sources) && value.sources.length === sources.length) inventories++;
		return clone(value, options);
	});
	const renamed = executeSoundscaperProjectCommand(history, command, { now: LATER });
	assert.equal(inventories, 2);
	assert.deepEqual(renamed.present, expected);
	assert.strictEqual(applySoundscaperProjectCommand(renamed.present, { type: 'project/rename', title: ' After ' }), renamed.present);
	assert.strictEqual(executeSoundscaperProjectCommand(renamed, { type: 'project/rename', title: ' After ' }), renamed);
	assert.equal(inventories, 2);
	const retained = renamed.undoStack[0]!.project.sources;
	assert.notEqual(renamed.present.sources, history.present.sources);
	assert.notEqual(renamed.present.sources[0], history.present.sources[0]);
	assert.notEqual(renamed.present.sources[0], retained[0]);
	assert.notEqual(retained[0], history.present.sources[0]);
});

test('a title change retains the detached, admitted selection arrays', context => {
	const sequenceId = 'main-sequence';
	const project = createSoundscaperProject({
		title: 'Before', now: NOW,
		timelineAnnotations: [{ id: 'cue', sequenceId, kind: 'marker', anchor: 'sample',
			positionFrame: 0, name: 'Cue', color: 'auto', batchId: null, opaqueExtensions: {} }],
		selection: { startFrame: 0, endFrame: 0, trackIds: [], clipIds: [], annotationIds: ['cue'] },
	});
	const clone = structuredClone;
	const selections: (typeof project.selection)[] = [];
	context.mock.method(globalThis, 'structuredClone', (value: unknown, options?: StructuredSerializeOptions) => {
		const copy = clone(value, options);
		if (value === project) selections.push({ ...(copy as typeof project).selection });
		return copy;
	});
	const edited = applySoundscaperProjectCommand(project, { type: 'project/rename', title: 'After' }, { now: LATER });
	assert.equal(selections.length, 1);
	assert.strictEqual(edited.selection.trackIds, selections[0]!.trackIds);
	assert.strictEqual(edited.selection.clipIds, selections[0]!.clipIds);
	assert.strictEqual(edited.selection.annotationIds, selections[0]!.annotationIds);
	assert.deepEqual(edited.selection.annotationIds, ['cue']);
	assert.notEqual(edited.selection.annotationIds, project.selection.annotationIds);
});

test('Soundscaper Undo admits the outgoing document once before taking its Redo snapshot', context => {
	const initial = createSoundscaperProjectHistory(createSoundscaperProject({ title: 'Before', now: NOW }));
	const edited = executeSoundscaperProjectCommand(initial, { type: 'project/rename', title: 'After' }, { now: LATER });
	const ownKeys = Reflect.ownKeys;
	let outgoingValidations = 0;
	context.mock.method(Reflect, 'ownKeys', (value: object) => {
		if (value === edited.present) outgoingValidations++;
		return ownKeys(value);
	});
	const undone = undoSoundscaperProjectCommand(edited, { now: LATER, playheadFrame: 12 });
	assert.equal(outgoingValidations, 2);
	assert.deepEqual(undone.redoStack[0]?.project, edited.present);
	assert.notEqual(undone.redoStack[0]?.project, edited.present);
	assert.equal(undone.redoStack[0]?.playheadFrame, 12);
	assert.equal(redoSoundscaperProjectCommand(undone, { now: LATER }).present.title, 'After');
});

test('Soundscaper Undo validates the incoming snapshot and its final stamped clone', context => {
	const project = createSoundscaperProject({ id: 'restore-project', title: 'Before', now: NOW });
	const opening = createSoundscaperProjectHistory(project);
	const changed = executeSoundscaperProjectCommand(opening, { type: 'project/rename', title: 'After' }, { now: NOW });
	const entry = changed.undoStack[0]!;
	const counts = { source: 0, unstamped: 0, stamped: 0 };
	const ownKeys = Reflect.ownKeys;
	context.mock.method(Reflect, 'ownKeys', (value: object) => {
		if ('id' in value && value.id === project.id && 'title' in value && value.title === 'Before') {
			if (value === entry.project) counts.source++;
			else if ('updatedAt' in value && value.updatedAt === LATER) counts.stamped++;
			else counts.unstamped++;
		}
		return ownKeys(value);
	});
	const restored = undoSoundscaperProjectCommand(changed, { now: LATER });
	assert.deepEqual(counts, { source: 2, unstamped: 0, stamped: 2 });
	assert.equal(restored.present.updatedAt, LATER);
	assert.equal(restored.present.revision, changed.present.revision + 1);
	assert.notEqual(restored.present, entry.project);
	assert.notEqual(restored.present.mixer, entry.project.mixer);
	assert.throws(() => undoSoundscaperProjectCommand({ ...changed,
		undoStack: [{ ...entry, project: { ...entry.project, schemaVersion: 999 } }],
	}, { now: LATER }), /exact Soundscaper project schema identity/u);
	assert.throws(() => undoSoundscaperProjectCommand(changed, { now: 'invalid' }), /timestamp|valid date/u);
	assert.throws(() => undoSoundscaperProjectCommand({
		...changed, present: { ...changed.present, revision: Number.MAX_SAFE_INTEGER },
	}, { now: LATER }), /revision overflowed/u);
});

test('Soundscaper history refuses to restore an entry belonging to another project', () => {
	const project = createSoundscaperProject({ id: 'editor-project', now: NOW });
	const foreign = createSoundscaperProject({ id: 'other-project', now: NOW });
	const history = createSoundscaperProjectHistory(project);
	const edited = executeSoundscaperProjectCommand(history, { type: 'project/rename', title: 'After' }, { now: LATER });
	const undoEntry = { ...edited.undoStack[0]!, project: foreign };
	assert.throws(() => undoSoundscaperProjectCommand({ ...edited, undoStack: [undoEntry] }), /history snapshot.*project ID/u);
	const undone = undoSoundscaperProjectCommand(edited, { now: LATER });
	const redoEntry = { ...undone.redoStack[0]!, project: foreign };
	assert.throws(() => redoSoundscaperProjectCommand({ ...undone, redoStack: [redoEntry] }), /history snapshot.*project ID/u);
	assert.equal(edited.present.id, project.id);
	assert.equal(undone.present.id, project.id);
});
