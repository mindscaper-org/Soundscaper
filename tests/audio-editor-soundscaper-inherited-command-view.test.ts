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
