/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
	createSoundscaperProjectHistory,
	executeSoundscaperProjectCommand,
	undoSoundscaperProjectCommand,
} from '../src/soundscaper/editor-project-history.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

const NOW = '2026-08-14T11:00:00.000Z';
const LATER = '2026-08-14T11:01:00.000Z';

test('a Soundscaper rename shares the admitted command view with its draft', context => {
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
	const updated = executeSoundscaperProjectCommand(history, { type: 'project/rename', title: 'After' }, { now: LATER });
	assert.equal(projectedMarkers, timelineAnnotations.length);
	assert.equal(updated.present.title, 'After');
	assert.deepEqual(updated.present.timelineAnnotations, project.timelineAnnotations);
	assert.equal(undoSoundscaperProjectCommand(updated).present.title, 'Before');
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
