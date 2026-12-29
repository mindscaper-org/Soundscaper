/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { validateSoundscaperProject, createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

void test('document admission avoids indexing mixer edges for an empty automation inventory', context => {
	const tracks = createFixtureArray(48, (index) => createAudioTrack({ id: `plain-track-${index}` }));
	const project = createSoundscaperProject({ id: 'plain-mixer-validation', tracks });
	const assignments = new Set(project.mixer.edges.map(({ id }) => id));
	let indexed = 0;
	const add = Set.prototype.add;
	const probe = context.mock.method(Set.prototype, 'add', function (this: Set<unknown>, value: unknown) {
		if (typeof value === 'string' && assignments.has(value) && new Error().stack?.includes('at validateAutomationLanes')) indexed += 1;
		return add.call(this, value);
	});
	try { assert.equal(validateSoundscaperProject(project), true); }
	finally { probe.mock.restore(); }
	assert.equal(indexed, 0);
	assert.throws(() => validateSoundscaperProject({ ...project, automationLanes: Object.assign([], { opaque: true }) }), /arrays cannot carry named or symbol properties/u);
	const lane = {
		id: 'route-curve', timebase: 'absolute-samples', address: { kind: 'edge', edgeId: project.mixer.edges[0]!.id, parameterId: 'level' },
		points: [{ id: 'start', position: 0, value: 1 }], segments: [],
	};
	const automated = createSoundscaperProject({ id: project.id, tracks, automationLanes: [lane] });
	assert.throws(() => validateSoundscaperProject({ ...automated, automationLanes: [{
		...lane, address: { ...lane.address, edgeId: 'absent-edge' },
	}] }), /references missing mixer edge/u);
});
