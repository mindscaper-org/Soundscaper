/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { repairSoundscaperProject } from '../src/soundscaper/editor-project-recovery-repair.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

void test('recovery admits intact timeline markers together when another section is damaged', context => {
	const original = markerProject(32);
	const damaged = { ...original, metadata: { damaged: true } };
	const { sizes, restore } = observeAnnotationDrafts(context, original.id);
	try {
		const result = repairSoundscaperProject(damaged, new Set());
		assert.deepEqual(result.project.timelineAnnotations, original.timelineAnnotations);
		assert.deepEqual(result.project.selection.annotationIds, original.selection.annotationIds);
		assert.ok(result.changes.some(change => change.path === 'metadata'));
		assert.ok(sizes.includes(0));
		assert.ok(sizes.includes(32));
		assert.deepEqual(sizes.filter(size => size > 0 && size < 32), []);
	} finally { restore(); }
});

void test('recovery reuses its private full marker array for admission', context => {
	const original = markerProject(32);
	const damaged = { ...original, metadata: { damaged: true } };
	let privateMarkers: unknown;
	let reused = false;
	const clone = globalThis.structuredClone;
	const monitor = context.mock.method(globalThis, 'structuredClone', <Value>(value: Value, options?: StructuredSerializeOptions): Value => {
		const copy = clone(value, options);
		if (value === damaged) privateMarkers = (copy as typeof damaged).timelineAnnotations;
		else if (value && typeof value === 'object' && 'timelineAnnotations' in value && privateMarkers
			&& value.timelineAnnotations === privateMarkers) reused = true;
		return copy;
	});
	try {
		const result = repairSoundscaperProject(damaged, new Set());
		assert.ok(reused, 'recovery never admitted the private marker array');
		assert.deepEqual(result.project.timelineAnnotations, original.timelineAnnotations);
		assert.notEqual(result.project.timelineAnnotations, original.timelineAnnotations);
	} finally { monitor.mock.restore(); }
});

void test('recovery batches valid markers around damage and reports the original positions', context => {
	const original = markerProject(96);
	const damaged = { ...original, timelineAnnotations: original.timelineAnnotations.map((marker, index) => {
		if (index === 2) return { ...marker, positionFrame: -1 };
		if (index === 72) return { ...marker, id: 'marker-0' };
		return marker;
	}) };
	const { sizes, restore } = observeAnnotationDrafts(context, original.id);
	try {
		const result = repairSoundscaperProject(damaged, new Set());
		assert.deepEqual(result.project.timelineAnnotations, original.timelineAnnotations.filter((_, index) => index !== 2 && index !== 72));
		assert.deepEqual(result.project.selection.annotationIds, ['marker-0', 'marker-95']);
		assert.deepEqual(result.changes.map(change => change.path).filter(path => path.startsWith('timelineAnnotations')), [
			'timelineAnnotations[2]', 'timelineAnnotations[72]',
		]);
		const intermediate = sizes.filter(size => size > 0 && size < 94);
		assert.ok(intermediate.length <= 40, `cloned ${String(intermediate.length)} partial marker drafts`);
	} finally { restore(); }
});

void test('recovery reports a rejected marker without readmitting the same draft', context => {
	const original = markerProject(4);
	const damaged = { ...original, timelineAnnotations: original.timelineAnnotations.map((marker, index) => (
		index === 2 ? { ...marker, positionFrame: -1 } : marker
	)) };
	const { sizes, restore } = observeAnnotationDrafts(context, original.id);
	try {
		const result = repairSoundscaperProject(damaged, new Set());
		assert.deepEqual(result.project.timelineAnnotations.map(marker => marker.id), ['marker-0', 'marker-1', 'marker-3']);
		const changes = result.changes.filter(change => change.path.startsWith('timelineAnnotations'));
		assert.deepEqual(changes.map(change => change.path), ['timelineAnnotations[2]']);
		assert.match(changes[0]!.reason, /^Removed or reset invalid data: .*positionFrame/u);
		assert.equal(sizes.filter(size => size === 2).length, 2);
	} finally { restore(); }
});

function observeAnnotationDrafts(context: TestContext, projectId: string) {
	const sizes: number[] = [];
	const clone = globalThis.structuredClone;
	const monitor = context.mock.method(globalThis, 'structuredClone', <Value>(value: Value, options?: StructuredSerializeOptions): Value => {
		if (value && typeof value === 'object' && 'id' in value && value.id === projectId
			&& 'timelineAnnotations' in value && Array.isArray(value.timelineAnnotations)) sizes.push(value.timelineAnnotations.length);
		return clone(value, options);
	});
	return { sizes, restore: () => { monitor.mock.restore(); } };
}

function markerProject(count: number) {
	const base = createSoundscaperProject({ id: 'annotation-repair-batch' });
	const timelineAnnotations = createFixtureArray(count, (index) => ({
		id: `marker-${String(index)}`, kind: 'marker', anchor: 'sample', sequenceId: base.primarySequenceId,
		name: `Field note ${String(index)}`, color: 'blue', positionFrame: index * 64, batchId: null, opaqueExtensions: {},
	}));
	return createSoundscaperProject({ ...base, timelineAnnotations,
		selection: { ...base.selection, annotationIds: ['marker-0', 'marker-2', `marker-${String(count - 1)}`] },
	});
}
