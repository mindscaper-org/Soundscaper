/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createFramescaperNestedSequenceMenuItems, createNestedSequenceEdit, readFramescaperNestedSequenceOptions } from '../src/common/editor/ui/framescaper-nested-sequence-menu.ts';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';
import { createEditorProjectRuntimeSelection } from '../src/framescaper/editor-project-runtime-selection.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { validateFramescaperSubsequencesSequence } from '../src/framescaper/editor-project-sequence-subsequence.ts';
import { importVideoCaptionTrackV1 } from '../src/common/editor/video-caption-track-v27.ts';
import { createVideoEditService, type VideoEditServiceDependencies } from '../src/common/editor/controller/clip-video/internal/video/video-edit-service.ts';
import { createVideoRetimeProgramStateResolver } from '../src/common/editor/controller/clip-video/internal/video/video-retime-program-state.ts';
import { createVideoRetimeProgramOrdinalBridge } from '../src/common/editor/video-retime-program-ordinal-bridge.ts';

const copy = { nestedSequences: 'Nested sequences', createSequence: 'Create shared sequence', addNestedSequence: 'Add nested placement',
	updateNestedSequence: 'Move nested sequence', removeNestedSequence: 'Remove nested sequence', deleteSequence: 'Delete shared sequence', sharedSequenceDefaultName: 'Shared sequence {number}' };

test('sequence deletion preserves caption-only authored content at command admission', () => {
	const runtime = createEditorProjectRuntimeSelection(PROFILE);
	const captions = importVideoCaptionTrackV1('WEBVTT\n\n00:00:00.100 --> 00:00:01.000\nDialogue\n', {
		format: 'webvtt', sampleRate: 48_000, trackId: 'dialogue', trackName: 'Dialogue', sequenceId: 'child', language: 'en',
	}).track;
	const project = createFramescaperProject(PROFILE, {
		id: 'caption-sequence', primarySequenceId: 'main', finishing: { captionTracks: [captions] },
		sequences: [{ id: 'main', trackIds: [] }, { id: 'child', trackIds: [] }, { id: 'empty', trackIds: [] }],
	});
	const history = runtime.createHistory(project);
	assert.throws(() => runtime.executeCommand(history, { type: 'sequence/delete', sequenceId: 'child' }), /caption/iu);
	assert.deepEqual(readFramescaperNestedSequenceOptions(project)?.deletable.map(({ id }) => id), ['empty']);
	const deleted = runtime.executeCommand(history, { type: 'sequence/delete', sequenceId: 'empty' });
	assert.deepEqual(deleted.present.sequences.map(({ id }) => id), ['main', 'child']);
});

test('Match frame uses the programme clock even with a child lane selected', () => {
	const runtime = createEditorProjectRuntimeSelection(PROFILE);
	const project = createFramescaperProject(PROFILE, {
		id: 'nested-match', primarySequenceId: 'main',
		sources: [{ id: 'camera', kind: 'video', name: 'Camera', storageKey: 'camera', mimeType: 'video/webm',
			frameRate: { num: 15, den: 1 }, sourceFrameCount: 30, sampleFrameCount: 96_000,
			sampleRate: 48_000, contentSha256: '0'.repeat(64), width: 96, height: 54 }],
		clips: [{ id: 'shot', kind: 'video', title: 'Shot', sourceId: 'camera', sequenceId: 'child',
			sequenceStartFrame: 0, sequenceFrameCount: 30, sourceInFrame: 0, sourceFrameCount: 15, retimeMap: null }],
		tracks: [{ id: 'picture', type: 'video', clipIds: ['shot'] }],
		sequences: [{ id: 'main', rate: { num: 30, den: 1 }, trackIds: [] },
			{ id: 'child', rate: { num: 30, den: 1 }, trackIds: ['picture'] }],
		subsequences: [{ id: 'placement', sequenceId: 'main', sourceSequenceId: 'child',
			sequenceStartFrame: 30, sequenceFrameCount: 30, sourceInFrame: 0, sourceFrameCount: 30 }],
	});
	const opened: unknown[] = [];
	const service = createVideoEditService({
		lifetime: { assertActive: () => undefined }, getPositionFrames: () => 64_000,
		getProject: () => runtime.projectForCommandConsumers(project), getSelectedTrackId: () => 'picture',
		editingBlocked: () => false, publishProjectState: () => undefined,
		commit: () => assert.fail('Match frame authored a command'),
		prepareThreePointEditCommand: () => assert.fail('Match frame prepared a command'),
		getVideoRetimeProgramState: createVideoRetimeProgramStateResolver({
			getProject: () => project, projectRuntime: runtime, createBridge: createVideoRetimeProgramOrdinalBridge,
		}),
		sourceMonitor: {
			openSource: (id: string, marks: unknown) => { opened.push([id, marks]); },
		} as unknown as VideoEditServiceDependencies['sourceMonitor'],
	});
	assert.equal(service.matchFrame().sourceFrame, 5);
	assert.deepEqual(opened, [['camera', { positionFrame: 5, markIn: 0, markOut: 15 }]]);
});

for (const sequenceId of ['main', 'shared-sequence-1']) test(`Project properties can change the rate of a referenced nested sequence: ${sequenceId}`, () => {
	const runtime = createEditorProjectRuntimeSelection(PROFILE);
	let history = runtime.createHistory(createFramescaperProject(PROFILE, { id: 'programme',
		sequences: [{ id: 'main', name: 'Main', rate: { num: 30, den: 1 }, trackIds: [] }], primarySequenceId: 'main' }));
	const menu = () => createFramescaperNestedSequenceMenuItems({ productId: 'framescaper', project: history.present, editingBlocked: false, copy }, {
		execute(command) { history = runtime.executeCommand(history, command as never); },
		open() { assert.fail('Only Create commits through the menu'); },
	});
	menu()?.items[0]?.onClick();
	history = runtime.executeCommand(history, { type: 'sequence/update', sequenceId: 'shared-sequence-1', changes: { rate: { num: 25, den: 1 } } });
	assert.deepEqual(history.present.sequences.find(sequence => sequence.id === 'shared-sequence-1')?.rate, { num: 25, den: 1 },
		'the ordinary rate control succeeds before the menu placement exists');
	const applyPlacement = (operation: 'add' | 'update', id: string, start: string, duration = '') => {
		const options = readFramescaperNestedSequenceOptions(history.present);
		assert.ok(options);
		const edit = createNestedSequenceEdit(options, operation, id, start, duration);
		assert.ok(edit);
		history = runtime.executeCommand(history, edit.command as never);
	};
	applyPlacement('add', 'shared-sequence-1', '0', '30');
	assert.equal(validateFramescaperSubsequencesSequence(PROFILE, history.present).length, 1);
	history = runtime.executeCommand(history, { type: 'sequence/update', sequenceId, changes: { name: 'Nested timing review' } });
	applyPlacement('update', 'nested-main-shared-sequence-1-1', '30');
	const before = history;
	const placement = validateFramescaperSubsequencesSequence(PROFILE, before.present)[0];
	const rate = sequenceId === 'main' ? { num: 24, den: 1 } : { num: 30, den: 1 };
	history = runtime.executeCommand(history, { type: 'sequence/update', sequenceId, changes: { rate } });
	assert.deepEqual(history.present.sequences.find(sequence => sequence.id === sequenceId)?.rate, rate);
	assert.deepEqual(validateFramescaperSubsequencesSequence(PROFILE, history.present)[0], { ...placement,
		...(sequenceId === 'main' ? { sequenceStartFrame: 24, sequenceFrameCount: 24 } : { sourceFrameCount: 30 }) });
	assert.equal(history.undoStack.length, before.undoStack.length + 1);
	const undone = runtime.undo(history);
	assert.deepEqual(validateFramescaperSubsequencesSequence(PROFILE, undone.present), [placement]);
	assert.deepEqual(undone.present.sequences, before.present.sequences);
	assert.deepEqual(validateFramescaperSubsequencesSequence(PROFILE, runtime.redo(undone).present),
		validateFramescaperSubsequencesSequence(PROFILE, history.present));
	assert.throws(() => runtime.executeCommand(history, { type: 'sequence/update', sequenceId,
		changes: { rate: { num: 30_000, den: 1_001 } } }), /off its exact frame grid/u,
		'a rate with no exact representation of the existing one-second placement still refuses instead of changing its duration');
	assert.deepEqual(validateFramescaperSubsequencesSequence(PROFILE, history.present)[0], { ...placement,
		...(sequenceId === 'main' ? { sequenceStartFrame: 24, sequenceFrameCount: 24 } : { sourceFrameCount: 30 }) });
});
