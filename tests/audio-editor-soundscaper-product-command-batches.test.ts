/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { AudioEditorCommand } from '../src/common/editor/commands/protocol.ts';
import { readSessionSnapshots, snapshotProjectState } from '../src/common/editor/session-snapshots.ts';
import { applySoundscaperProjectCommand as apply } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperProjectHistory, executeSoundscaperProjectCommand, undoSoundscaperProjectCommand } from '../src/soundscaper/editor-project-history.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

const NOW = '2026-12-11T12:00:00.000Z';
const snapshot = { type: 'project/snapshot-create', id: 'alternate', name: 'Alternate', createdAt: NOW } as const;
const restore = { type: 'project/snapshot-restore', id: snapshot.id } as const;
const renameSequence = { type: 'mastering-sequence/rename', sequenceId: 'album', name: 'Master' } as const;

void test('changing an automation lane establishes a revision without serializing the complete document', context => {
	const initial = createSoundscaperProject({ id: 'mixer-automation-history', now: NOW,
		metadata: { comments: 'Recorder note. '.repeat(2_000) },
		tracks: createFixtureArray(64, (index) => ({ type: 'audio' as const, id: `dialogue-${index}`, name: `Dialogue ${index}` })),
	});
	const edge = initial.mixer.edges.find(({ source }) => source.kind === 'track' && source.id === 'dialogue-0');
	assert.ok(edge);
	const command = { type: 'automation-lane/set', laneId: 'dialogue-edge-lane', expected: null, lane: {
		id: 'dialogue-edge-lane', timebase: 'absolute-samples', address: { kind: 'edge', edgeId: edge.id, parameterId: 'level' },
		points: [{ id: 'opening', position: 0, value: 0.5 }], segments: [],
	} } as const;
	const stringify = JSON.stringify;
	let comparisonBytes = 0;
	const serialization = context.mock.method(JSON, 'stringify', (...args: Parameters<typeof stringify>) => {
		const value: unknown = args[0];
		const json = stringify(...args);
		if (value && typeof value === 'object' && 'id' in value && value.id === initial.id && 'sources' in value
			&& new Error().stack?.includes('at applyPreparedSoundscaperProjectFoundationCommand (')) comparisonBytes += Buffer.byteLength(json);
		return json;
	});
	let edited: ReturnType<typeof createSoundscaperProject>;
	try { edited = apply(initial, command, { now: NOW }); }
	finally { serialization.mock.restore(); }
	assert.equal(edited.revision, initial.revision + 1);
	assert.deepEqual(edited.automationLanes, [command.lane]);
	assert.deepEqual(edited.metadata, initial.metadata);
	assert.deepEqual(initial.automationLanes, []);
	assert.strictEqual(apply(edited, { ...command, expected: command.lane }, { now: NOW }), edited);
	assert.equal(comparisonBytes, 0);
});

void test('routing graph and automation commands defer document copies to publication', context => {
	const initial = createSoundscaperProject({ id: 'mixer-history-custody', now: NOW,
		tracks: createFixtureArray(64, (index) => ({ type: 'audio' as const, id: `dialogue-${index}`, name: `Dialogue ${index}` })),
	});
	const edge = initial.mixer.edges.find(({ source }) => source.kind === 'track' && source.id === 'dialogue-0');
	assert.ok(edge);
	const graph = { ...initial.mixer, edges: initial.mixer.edges.map(route => route === edge ? { ...route, level: 0.75 } : route) };
	const clone = globalThis.structuredClone;
	const projectCopies = { intermediate: 0, publication: 0 };
	const probe = context.mock.method(globalThis, 'structuredClone', (value: unknown, options?: StructuredSerializeOptions) => {
		if (value && typeof value === 'object' && 'id' in value && value.id === initial.id && 'tracks' in value) {
			const stack = new Error().stack ?? '';
			if (stack.includes('at applyCommandTree (')) projectCopies.intermediate++;
			else if (stack.includes('at applyPreparedSoundscaperProjectFoundationCommand (')) projectCopies.publication++;
		}
		return clone(value, options);
	});
	const graphCommand = { type: 'mixer-graph/set', expected: initial.mixer, mixer: graph } as const;
	const laneCommand = { type: 'automation-lane/set', laneId: 'dialogue-edge-lane', expected: null, lane: {
		id: 'dialogue-edge-lane', timebase: 'absolute-samples', address: { kind: 'edge', edgeId: edge.id, parameterId: 'level' },
		points: [{ id: 'opening', position: 0, value: 0.5 }], segments: [],
	} } as const;
	let history;
	try {
		history = executeSoundscaperProjectCommand(createSoundscaperProjectHistory(initial), graphCommand, { now: NOW });
		history = executeSoundscaperProjectCommand(history, laneCommand, { now: NOW });
	} finally { probe.mock.restore(); }
	assert.equal(history.present.revision, initial.revision + 2);
	assert.equal(history.present.mixer.edges.find(route => route.id === edge.id)?.level, 0.75);
	assert.deepEqual(history.present.automationLanes[0], laneCommand.lane);
	assert.notStrictEqual(history.present.tracks, initial.tracks);
	assert.equal(history.undoStack.length, 2);
	const undone = undoSoundscaperProjectCommand(undoSoundscaperProjectCommand(history, { now: NOW }), { now: NOW });
	assert.deepEqual(undone.present.mixer, initial.mixer);
	assert.deepEqual(undone.present.automationLanes, []);
	assert.deepEqual(projectCopies, { intermediate: 0, publication: 2 });
});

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
