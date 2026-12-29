/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { repairSoundscaperProject } from '../src/soundscaper/editor-project-recovery-repair.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

void test('unrelated recovery damage can restore all intact automation lanes together', context => {
	const original = automatedProject();
	const damaged = { ...original, metadata: { damaged: true } };
	const { counts, restore } = observeLaneDrafts(context, original.id);
	try {
		const result = repairSoundscaperProject(damaged, new Set());
		assert.deepEqual(result.project.automationLanes, original.automationLanes);
		assert.ok(result.changes.some(change => change.path === 'metadata'));
		assert.ok(counts.includes(0));
		assert.ok(counts.includes(original.automationLanes.length));
		assert.deepEqual(counts.filter(count => count > 0 && count < original.automationLanes.length), []);
	} finally { restore(); }
});

void test('recovery batches valid automation lanes around damaged slots', context => {
	const original = automatedProject(96);
	const damaged = { ...original, automationLanes: original.automationLanes.map((lane, index) => {
		if (index === 5) return { ...lane, timebase: 'invalid' };
		if (index === 72) return { ...lane, id: original.automationLanes[0]!.id };
		return lane;
	}) };
	const { counts, restore } = observeLaneDrafts(context, original.id);
	try {
		const result = repairSoundscaperProject(damaged, new Set());
		assert.deepEqual(result.project.automationLanes, original.automationLanes.filter((_, index) => index !== 5 && index !== 72));
		assert.deepEqual(result.changes.filter(change => change.path.startsWith('automationLanes')).map(change => change.path),
			['automationLanes[5]', 'automationLanes[72]']);
		const intermediate = counts.filter(count => count > 0 && count < 94);
		assert.ok(intermediate.length <= 40, `cloned ${String(intermediate.length)} partial automation drafts`);
	} finally { restore(); }
});

function observeLaneDrafts(context: TestContext, projectId: string) {
	const counts: number[] = [];
	const clone = globalThis.structuredClone;
	const monitor = context.mock.method(globalThis, 'structuredClone', <Value>(value: Value, options?: StructuredSerializeOptions): Value => {
		if (value && typeof value === 'object' && 'id' in value && value.id === projectId
			&& 'automationLanes' in value && Array.isArray(value.automationLanes)) counts.push(value.automationLanes.length);
		return clone(value, options);
	});
	return { counts, restore: () => { monitor.mock.restore(); } };
}

function automatedProject(count = 24) {
	const tracks = createFixtureArray(count, (index) => createAudioTrack({ id: `lane-track-${String(index)}` }));
	return createSoundscaperProject({ id: 'bulk-recovery-automation', tracks,
		automationLanes: tracks.map((track, index) => ({ id: `track-gain-${String(index)}`,
			address: { kind: 'strip', strip: { kind: 'track', id: track.id }, parameterId: 'gain' },
			timebase: 'absolute-samples', points: [{ id: 'start', position: 0, value: 0.5 + index / (count * 2) }], segments: [],
		})),
	});
}
