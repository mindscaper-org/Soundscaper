/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

void test('ordinary edits skip mixer normalization for an empty automation lane list', context => {
	const tracks = createFixtureArray(48, (index) => createAudioTrack({ id: `plain-track-${String(index)}` }));
	const project = createSoundscaperProject({ id: 'mixer-command-without-lanes', tracks });
	const originalFreeze = Object.freeze;
	let reconciledAssignments = 0;
	const observedFreeze = context.mock.method(Object, 'freeze', (value: unknown) => {
		if (value && typeof value === 'object' && 'kind' in value && value.kind === 'assignment'
			&& new Error().stack?.includes('at reconcileLanesAfterInheritedCommand')) reconciledAssignments += 1;
		return originalFreeze(value);
	});
	let result: typeof project;
	try {
		result = applySoundscaperProjectCommand(project, { type: 'project/rename', title: 'Renamed' });
	} finally { observedFreeze.mock.restore(); }
	assert.equal(result.title, 'Renamed');
	assert.deepEqual(result.automationLanes, []);
	assert.deepEqual(result.mixer, project.mixer);
	assert.equal(reconciledAssignments, 0);
});

void test('mixer edits reconcile the same track effect rack once for all automation lanes', () => {
	const effects = createFixtureArray(16, (index) => ({
		id: `tracked-rack-filter-${String(index)}`, type: 'highpass', enabled: true, params: { frequency: 1_000, q: 1 },
	}));
	const track = createAudioTrack({ id: 'mixer-automation-track', effects });
	const lanes = effects.map(({ id }, index) => ({
		id: `automation-lane-${String(index)}`, timebase: 'absolute-samples',
		address: { kind: 'effect', strip: { kind: 'track', id: track.id }, effectId: id, parameterId: 'frequency' },
		points: [{ id: `point-${String(index)}`, position: 0, value: 1_000 }], segments: [],
	}));
	const project = createSoundscaperProject({ id: 'mixer-command-rack-index', tracks: [track], automationLanes: lanes });
	const originalMap = Array.prototype.map;
	let rackReads = 0;
	function editAndCount(input: typeof project) {
		rackReads = 0;
		Array.prototype.map = new Proxy(originalMap, {
			apply(target, receiver, args) {
				if (Array.isArray(receiver) && receiver.length === effects.length && receiver[0]?.id === effects[0]?.id) rackReads += 1;
				return Reflect.apply(target, receiver, args);
			},
		});
		let edited: typeof project;
		try {
			edited = applySoundscaperProjectCommand(input,
				{ type: 'mixer/bus-add', busType: 'group', bus: { id: 'automation-group', name: 'Group' } });
		} finally { Array.prototype.map = originalMap; }
		assert.deepEqual(edited.automationLanes, input.automationLanes);
		return rackReads;
	}
	const singleLaneReads = editAndCount({ ...project, automationLanes: project.automationLanes.slice(0, 1) });
	assert.equal(editAndCount(project), singleLaneReads);

	const removedEffect = effects[7]!;
	const removed = applySoundscaperProjectCommand(project, {
		type: 'effect/remove', scope: 'track', trackId: track.id, effectId: removedEffect.id,
	});
	assert.deepEqual(removed.automationLanes, project.automationLanes.filter(lane => lane.id !== lanes[7]?.id));
});
