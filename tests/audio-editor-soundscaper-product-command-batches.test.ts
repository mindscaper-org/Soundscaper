/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { AudioEditorCommand } from '../src/common/editor/commands/protocol.ts';
import { readSessionSnapshots, snapshotProjectState } from '../src/common/editor/session-snapshots.ts';
import { applySoundscaperProjectCommand as apply } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperProjectHistory, executeSoundscaperProjectCommand, undoSoundscaperProjectCommand } from '../src/soundscaper/editor-project-history.ts';

const NOW = '2026-12-11T12:00:00.000Z';
const snapshot = { type: 'project/snapshot-create', id: 'alternate', name: 'Alternate', createdAt: NOW } as const;
const restore = { type: 'project/snapshot-restore', id: snapshot.id } as const;
const renameSequence = { type: 'mastering-sequence/rename', sequenceId: 'album', name: 'Master' } as const;

test('mastering and timeline edits in a nested batch share one undo entry and follow command order', () => {
	const initial = fixture();
	const command = { type: 'batch', commands: [
		{ type: 'mastering-sequence/add', sequence: { id: 'album', sequenceId: initial.primarySequenceId, name: 'Draft', entries: [] } },
		{ type: 'batch', commands: [gain(0.25), renameSequence] },
	] } as const;
	const history = executeSoundscaperProjectCommand(createSoundscaperProjectHistory(initial), command, { now: NOW });
	assert.equal(history.present.revision, initial.revision + 1);
	assert.equal(history.present.tracks[0]?.gain, 0.25);
	assert.equal(history.present.masteringSequences[0]?.name, 'Master');
	assert.equal(history.undoStack.length, 1);
	const undone = undoSoundscaperProjectCommand(history, { now: NOW });
	assert.equal(undone.present.tracks[0]?.gain, 1);
	assert.deepEqual(undone.present.masteringSequences, []);
	assert.throws(() => apply(initial, { type: 'batch', commands: [...command.commands, { ...renameSequence, sequenceId: 'missing' }] }), /missing/u);
	assert.equal(initial.tracks[0]?.gain, 1);
	assert.deepEqual(initial.masteringSequences, []);
});

test('a batch restoring the already active snapshot stays out of undo history', () => {
	const initial = apply(fixture(), snapshot, { now: NOW });
	const history = createSoundscaperProjectHistory(initial);
	const command = { type: 'batch', commands: [gain(1), { type: 'batch', commands: [restore] }] } as const;
	assert.strictEqual(apply(initial, command), initial);
	assert.strictEqual(executeSoundscaperProjectCommand(history, command), history);
});

test('a batch that undoes its own timeline edits preserves the project and undo stack', () => {
	const initial = apply(fixture(), snapshot, { now: NOW });
	const history = createSoundscaperProjectHistory(initial);
	const command = { type: 'batch', commands: [gain(0.25), restore] } as const;
	const result = executeSoundscaperProjectCommand(history, command, { now: NOW });
	assert.equal(result.present.tracks[0]?.gain, initial.tracks[0]?.gain);
	assert.equal(result.undoStack.length, 0);
	assert.strictEqual(result, history);
});

test('an ordered product batch consumes only one safe revision even after multiple child edits', () => {
	const initial = fixture(Number.MAX_SAFE_INTEGER - 1);
	const result = apply(initial, { type: 'batch', commands: [gain(0.25), snapshot, gain(0.5)] }, { now: NOW });
	assert.equal(result.revision, Number.MAX_SAFE_INTEGER);
	assert.equal(result.tracks[0]?.gain, 0.5);
	assert.equal(snapshotProjectState(result, readSessionSnapshots(result)[0]!).tracks[0]?.gain, 0.25);
});

test('ordered batches publish the final detached draft without copying it again', context => {
	const initial = fixture();
	const clone = globalThis.structuredClone;
	let finalDraftCopies = 0;
	context.mock.method(globalThis, 'structuredClone', (value: unknown) => {
		const project = value as Partial<ReturnType<typeof fixture>> | null | undefined;
		if (project?.id === initial.id && project.revision === initial.revision && project.tracks?.[0]?.gain === 0.25) {
			finalDraftCopies += 1;
		}
		return clone(value);
	});
	const result = apply(initial, { type: 'batch', commands: [snapshot, gain(0.25)] }, { now: NOW });
	assert.equal(result.tracks[0]?.gain, 0.25);
	assert.equal(initial.tracks[0]?.gain, 1);
	assert.equal(finalDraftCopies, 1);
});

test('renaming a snapshot to its existing name preserves history without copying the complete project', context => {
	const history = createSoundscaperProjectHistory(apply(fixture(), snapshot, { now: NOW }));
	const command = { type: 'project/snapshot-rename', id: snapshot.id, name: ` ${snapshot.name} ` } as const;
	const clone = globalThis.structuredClone;
	let projectCopies = 0;
	context.mock.method(globalThis, 'structuredClone', (value: unknown) => {
		if (value === history.present) projectCopies += 1;
		return clone(value);
	});
	assert.strictEqual(executeSoundscaperProjectCommand(history, command), history);
	assert.equal(projectCopies, 0);
	const renamed = apply(history.present, { ...command, name: 'New name' });
	assert.equal(renamed.revision, history.present.revision + 1);
	assert.notStrictEqual(renamed.tracks, history.present.tracks);
	assert.equal(readSessionSnapshots(renamed)[0]?.name, 'New name');
	assert.equal(readSessionSnapshots(history.present)[0]?.name, snapshot.name);
});

test('a mastering no-op returns without copying the complete project', context => {
	const initial = fixture();
	const project = apply(initial, { type: 'mastering-sequence/add', sequence: {
		id: 'album', sequenceId: initial.primarySequenceId, name: renameSequence.name, entries: [],
	} });
	const clone = globalThis.structuredClone;
	let projectCopies = 0;
	context.mock.method(globalThis, 'structuredClone', (value: unknown) => {
		if (value === project) projectCopies += 1;
		return clone(value);
	});
	assert.strictEqual(apply(project, renameSequence), project);
	assert.equal(projectCopies, 0);
});

function fixture(revision = 0) {
	return createSoundscaperProject({ id: 'ordered-editor-commands', revision, now: NOW,
		tracks: [{ id: 'voice', type: 'audio' }] });
}

function gain(value: number): AudioEditorCommand {
	return { type: 'track/update', trackId: 'voice', changes: { gain: value } };
}
