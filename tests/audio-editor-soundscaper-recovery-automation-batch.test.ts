/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { repairSoundscaperProject } from '../src/soundscaper/editor-project-recovery-repair.ts';

void test('unrelated recovery damage can restore all intact automation lanes together', context => {
	const original = automatedProject();
	const damaged = { ...original, metadata: { damaged: true } };
	const counts: number[] = [];
	const clone = globalThis.structuredClone;
	const monitor = context.mock.method(globalThis, 'structuredClone', <Value>(value: Value, options?: StructuredSerializeOptions): Value => {
		if (value && typeof value === 'object' && 'id' in value && value.id === original.id
			&& 'automationLanes' in value && Array.isArray(value.automationLanes)) counts.push(value.automationLanes.length);
		return clone(value, options);
	});
	try {
		const result = repairSoundscaperProject(damaged, new Set());
		assert.deepEqual(result.project.automationLanes, original.automationLanes);
		assert.ok(result.changes.some(change => change.path === 'metadata'));
		assert.ok(counts.includes(0));
		assert.ok(counts.includes(original.automationLanes.length));
		assert.deepEqual(counts.filter(count => count > 0 && count < original.automationLanes.length), []);
	} finally { monitor.mock.restore(); }
});

void test('recovery isolates invalid automation lanes while preserving the original surviving order', () => {
	const original = automatedProject();
	const damaged = { ...original, automationLanes: original.automationLanes.map((lane, index) => {
		if (index === 5) return { ...lane, timebase: 'invalid' };
		if (index === 18) return { ...lane, id: original.automationLanes[0]!.id };
		return lane;
	}) };
	const result = repairSoundscaperProject(damaged, new Set());
	assert.deepEqual(result.project.automationLanes, original.automationLanes.filter((_, index) => index !== 5 && index !== 18));
	assert.deepEqual(result.changes.filter(change => change.path.startsWith('automationLanes')).map(change => change.path),
		['automationLanes[5]', 'automationLanes[18]']);
});

function automatedProject() {
	const tracks = Array.from({ length: 24 }, (_, index) => createAudioTrack({ id: `lane-track-${String(index)}` }));
	return createSoundscaperProject({ id: 'bulk-recovery-automation', tracks,
		automationLanes: tracks.map((track, index) => ({ id: `track-gain-${String(index)}`,
			address: { kind: 'strip', strip: { kind: 'track', id: track.id }, parameterId: 'gain' },
			timebase: 'absolute-samples', points: [{ id: 'start', position: 0, value: 0.5 + index / 48 }], segments: [],
		})),
	});
}
