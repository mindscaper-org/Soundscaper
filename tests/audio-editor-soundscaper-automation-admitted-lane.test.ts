/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { resolveSoundscaperAutomationTarget } from '../src/soundscaper/editor-automation-controller.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

void test('resolving an admitted automation lane retains its exact compiled curve', () => {
	const points = createFixtureArray(4_096, (frame) => ({
		id: `gain-${frame}`, position: frame, value: (frame % 2 + 1) / 4,
	}));
	const project = createSoundscaperProject({
		id: 'admitted-automation', tracks: [createAudioTrack({ id: 'dialogue', gain: 0.75 })],
		automationLanes: [{
			id: 'dialogue-gain', timebase: 'absolute-samples',
			address: { kind: 'strip', strip: { kind: 'track', id: 'dialogue' }, parameterId: 'gain' },
			points, segments: createFixtureArray(points.length - 1, () => ({ kind: 'linear' })),
		}],
	});
	const admitted = project.automationLanes[0];
	assert.ok(admitted);
	const target = resolveSoundscaperAutomationTarget(project, admitted.id);
	assert.ok(target);
	assert.deepEqual(target.lane.points, points);
	assert.equal(target.controlValue, 0.75);
	assert.ok(target.lane === admitted, 'the admitted lane already owns its compiled curve');
	const reloaded = structuredClone(project);
	const restored = resolveSoundscaperAutomationTarget(reloaded, admitted.id);
	assert.ok(restored);
	assert.deepEqual(restored.lane, admitted);
	assert.notStrictEqual(restored.lane, reloaded.automationLanes[0]);
	assert.ok(Object.isFrozen(restored.lane.points));
});
