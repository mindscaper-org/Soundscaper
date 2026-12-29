/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { validateSoundscaperProject } from '../src/soundscaper/editor-project-validation.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

void test('automation validation admits a shared effect rack once for all addressed effects', () => {
	const effects = createFixtureArray(16, (index) => ({
		id: `rack-filter-${String(index)}`, type: 'highpass', enabled: true, params: { frequency: 1_000, q: 1 },
	}));
	const track = createAudioTrack({ id: 'automation-index-track', effects });
	const lanes = effects.map(({ id }, index) => ({
		id: `automation-lane-${String(index)}`, timebase: 'absolute-samples',
		address: { kind: 'effect', strip: { kind: 'track', id: track.id }, effectId: id, parameterId: 'frequency' },
		points: [{ id: `point-${String(index)}`, position: 0, value: 1_000 }], segments: [],
	}));
	const project = createSoundscaperProject({ id: 'automation-rack-index', tracks: [track], automationLanes: lanes } as never);
	let rackReads = 0;
	const observed = { ...project, tracks: project.tracks.map(row => row.type === 'audio' ? {
		...row,
		effects: new Proxy(row.effects, {
			get(target, key, receiver) {
				if (key === 'map') rackReads += 1;
				return Reflect.get(target, key, receiver);
			},
		}),
	} : row) };
	assert.equal(validateSoundscaperProject({ ...observed, automationLanes: observed.automationLanes.slice(0, 1) }), true);
	const singleLaneReads = rackReads;
	rackReads = 0;
	assert.equal(validateSoundscaperProject(observed), true);
	assert.equal(rackReads, singleLaneReads);
	const unavailable = observed.automationLanes.map((lane, index) => index === 1 ? {
		...lane, address: { ...lane.address, effectId: 'no-such-filter' },
	} : lane);
	assert.throws(() => validateSoundscaperProject({ ...observed, automationLanes: unavailable }),
		/references missing effect no-such-filter/u);
});
