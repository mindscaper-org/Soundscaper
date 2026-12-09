/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { selectedLabelsForProject } from '../src/common/editor/label-clipboard-selection.ts';
import { createSelectedLabelClipboardService } from '../src/common/editor/controller/edit/internal/selected-label-clipboard.ts';

test('empty label selection never scans a large cue sheet during snapshots or ordinary media edits', () => {
	let labelReads = 0, projectReads = 0;
	const labels = Array.from({ length: 100_000 }, (_, index) => ({ id: `cue-${String(index)}` }));
	const project = { id: 'large-cues', sampleRate: 48_000, tracks: [{ id: 'cues', type: 'label',
		get labels() { labelReads++; return labels; } }] };
	const state = { selectedLabels: [], selectedLabelsProjectId: project.id,
		selectedTrackId: null, selectedClipId: null, clipboard: {
			schemaVersion: 1 as const, sampleRate: 48_000, durationFrames: 1, tracks: [],
		} };
	assert.deepEqual(selectedLabelsForProject(project, state), []);
	assert.equal(labelReads, 0, 'empty published selection must not index 100,000 cue IDs');
	const service = createSelectedLabelClipboardService({ state,
		getProject() { projectReads++; return project; }, getPositionFrames: () => 0,
		createId: () => 'unused', updateSelection() {}, commit() {}, prepareClipboard: () => () => undefined,
		publish() {}, copy: { labelTrackMissing: 'Missing labels' }, setStatus() {},
	});
	for (const action of ['delete', 'duplicate', 'copy', 'cut', 'cut-per-track-ripple', 'paste']) {
		assert.equal(service.handle(action), false, 'the native media dispatcher retains ownership');
	}
	assert.equal(projectReads, 0, 'unrelated edits bypass label project resolution entirely');
	assert.equal(labelReads, 0);
});

test('snapshot selection stops reading cue IDs when every selected label has been found', () => {
	let reads = 0;
	const labels = Array.from({ length: 6000 }, (_, index) => ({
		get id() { reads++; return `cue-${index}`; },
	}));
	const project = { id: 'large-cues', tracks: [{ id: 'cues', type: 'label', labels }] };
	const selection = (labelId: string) => ({ trackId: 'cues', labelId });
	const selectedLabels = [selection('cue-4'), selection('cue-1'), selection('cue-4')];
	const state = { selectedLabels, selectedLabelsProjectId: project.id };
	assert.deepEqual(selectedLabelsForProject(project, state), selectedLabels);
	assert.equal(reads, 5);

	reads = 0;
	assert.deepEqual(selectedLabelsForProject(project, { ...state,
		selectedLabels: [selection('removed'), ...selectedLabels, selection('cue-5999')] }),
	[...selectedLabels, selection('cue-5999')]);
	assert.equal(reads, 6000, 'a stale identity cannot hide a valid later selection');
});

test('refused label selection retains the previous track, clip and annotation focus', () => {
	const state = { selectedTrackId: 'audio', selectedClipId: 'clip', selectedAnnotationId: 'annotation',
		selectedLabels: [], clipboard: null };
	const before = { ...state };
	const service = createSelectedLabelClipboardService({ state, getProject: () => ({ id: 'read-only', sampleRate: 48_000,
		tracks: [{ type: 'label', id: 'labels', labels: [{ id: 'cue', title: 'Cue', startFrame: 12, endFrame: 24 }] }] }),
		getPositionFrames: () => 0, createId: () => 'unused', updateSelection() { throw new Error('Read only'); },
		commit() {}, prepareClipboard: () => () => undefined, publish() {}, copy: { labelTrackMissing: 'Missing labels' }, setStatus() {},
	});
	assert.throws(() => service.select('labels', 'cue'), /read only/iu);
	assert.deepEqual(state, before);
});
