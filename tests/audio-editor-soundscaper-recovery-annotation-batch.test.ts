/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { repairSoundscaperProject } from '../src/soundscaper/editor-project-recovery-repair.ts';

void test('recovery admits intact timeline markers together when another section is damaged', context => {
	const original = markerProject(32);
	const damaged = { ...original, metadata: { damaged: true } };
	const sizes: number[] = [];
	const clone = globalThis.structuredClone;
	const monitor = context.mock.method(globalThis, 'structuredClone', <Value>(value: Value, options?: StructuredSerializeOptions): Value => {
		if (value && typeof value === 'object' && 'id' in value && value.id === original.id
			&& 'timelineAnnotations' in value && Array.isArray(value.timelineAnnotations)) sizes.push(value.timelineAnnotations.length);
		return clone(value, options);
	});
	try {
		const result = repairSoundscaperProject(damaged, new Set());
		assert.deepEqual(result.project.timelineAnnotations, original.timelineAnnotations);
		assert.deepEqual(result.project.selection.annotationIds, original.selection.annotationIds);
		assert.ok(result.changes.some(change => change.path === 'metadata'));
		assert.ok(sizes.includes(0));
		assert.ok(sizes.includes(32));
		assert.deepEqual(sizes.filter(size => size > 0 && size < 32), []);
	} finally { monitor.mock.restore(); }
});

void test('recovery reports damaged timeline markers at their original indices and preserves selection of survivors', () => {
	const original = markerProject(6);
	const damaged = { ...original, timelineAnnotations: original.timelineAnnotations.map((marker, index) => {
		if (index === 2) return { ...marker, positionFrame: -1 };
		if (index === 4) return { ...marker, id: 'marker-0' };
		return marker;
	}) };
	const result = repairSoundscaperProject(damaged, new Set());
	assert.deepEqual(result.project.timelineAnnotations, original.timelineAnnotations.filter((_, index) => index !== 2 && index !== 4));
	assert.deepEqual(result.project.selection.annotationIds, ['marker-0', 'marker-5']);
	assert.deepEqual(result.changes.map(change => change.path).filter(path => path.startsWith('timelineAnnotations')), [
		'timelineAnnotations[2]', 'timelineAnnotations[4]',
	]);
});

function markerProject(count: number) {
	const base = createSoundscaperProject({ id: 'annotation-repair-batch' });
	const timelineAnnotations = Array.from({ length: count }, (_, index) => ({
		id: `marker-${String(index)}`, kind: 'marker', anchor: 'sample', sequenceId: base.primarySequenceId,
		name: `Field note ${String(index)}`, color: 'blue', positionFrame: index * 64, batchId: null, opaqueExtensions: {},
	}));
	return createSoundscaperProject({ ...base, timelineAnnotations,
		selection: { ...base.selection, annotationIds: ['marker-0', 'marker-2', `marker-${String(count - 1)}`] },
	});
}
