/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { createAddTrackCommand } from '../src/common/editor/commands/factories.ts';
import { createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import {
	createSoundscaperProjectHistory,
	executeSoundscaperProjectCommand,
	type SoundscaperProjectHistory,
} from '../src/soundscaper/editor-project-history.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperProjectRuntimeSelection } from '../src/soundscaper/editor-project-runtime-selection.ts';

const NOW = '2026-09-05T09:00:00.000Z';
const LIMIT = 4;

/** The macro's own commit, typed the way the history receives it. */
const NAMED_MACRO_RUN = { type: 'macro/run', name: 'Restoration' } as unknown;

/**
 * Where a macro opens, read the way the macro transaction reads it
 * (src/common/editor/controller/document/project-mutation-service.ts): a position in the
 * whole sequence of commits, so the bounded stack shifting underneath it while
 * the macro runs cannot make it name a different entry.
 */
function macroDepth(history: SoundscaperProjectHistory) {
	const value = history as Readonly<{ dropped?: unknown }>;
	return (typeof value.dropped === 'number' ? value.dropped : 0) + history.undoStack.length;
}

function trackNames(history: SoundscaperProjectHistory): readonly string[] {
	return history.present.tracks.map(({ name }) => name);
}

function commit(history: SoundscaperProjectHistory, name: string) {
	return executeSoundscaperProjectCommand(
		history,
		createAddTrackCommand(createAudioTrack({ id: name, name, clipIds: [] })),
		{ now: NOW },
	);
}

function historyWith(names: readonly string[]) {
	let history = createSoundscaperProjectHistory(createSoundscaperProject({
		id: 'macro-full-stack-project',
		title: 'Macro full stack',
		now: NOW,
		tracks: [createAudioTrack({ id: 'voice', name: 'voice', clipIds: [] })],
		sequences: [{ id: 'main-sequence', trackIds: ['voice'] }],
		primarySequenceId: 'main-sequence',
	}), { limit: LIMIT });
	for (const name of names) history = commit(history, name);
	return history;
}

test('a macro that committed nothing leaves the opening history unchanged', () => {
	const runtime = createSoundscaperProjectRuntimeSelection();
	const opened = historyWith(['user-a', 'user-b', 'user-c', 'user-d']);
	const depth = macroDepth(opened);
	assert.strictEqual(runtime.collapseHistory(opened, depth, NAMED_MACRO_RUN, opened), opened);
	assert.strictEqual(runtime.rollbackHistory(opened, depth, { now: NOW }, opened), opened);
});

test('runtime macro collapse uses the opening checkpoint after all opening steps leave the undo stack', () => {
	const runtime = createSoundscaperProjectRuntimeSelection();
	const opened = historyWith(['user-a', 'user-b', 'user-c', 'user-d']);
	const live = addMacroSteps(opened);
	assert.ok(live.dropped > macroDepth(opened));
	const collapsed = runtime.collapseHistory(live, macroDepth(opened), NAMED_MACRO_RUN, opened);
	assert.deepEqual(trackNames(collapsed), trackNames(live));
	assert.deepEqual(collapsed.undoStack.slice(0, -1), opened.undoStack.slice(1));
	assert.deepEqual(collapsed.undoStack.at(-1)?.command, { type: 'macro/run', name: 'Restoration' });
	const undone = runtime.undo(collapsed, { now: NOW });
	assert.deepEqual(trackNames(undone), trackNames(opened));
});

test('runtime macro rollback preserves the opening undo and redo stacks after long runs', () => {
	const runtime = createSoundscaperProjectRuntimeSelection();
	const opened = runtime.undo(historyWith(['user-a', 'user-b', 'user-c', 'user-d']), { now: NOW });
	const live = addMacroSteps(opened);
	assert.ok(live.dropped > macroDepth(opened));
	const rolled = runtime.rollbackHistory(live, macroDepth(opened), { now: NOW }, opened);
	assert.deepEqual(trackNames(rolled), trackNames(opened));
	assert.deepEqual(rolled.undoStack, opened.undoStack);
	assert.deepEqual(rolled.redoStack, opened.redoStack);
	assert.equal(rolled.dropped, opened.dropped);
	assert.equal(rolled.present.revision, live.present.revision + 1);
});

test('editor commands reuse validation of deeply frozen undo documents', () => {
	const opened = historyWith(['user-a', 'user-b']);
	const [entry, ...remaining] = opened.undoStack;
	let historicalReads = 0;
	const project = new Proxy(freezeTree(structuredClone(entry.project)), {
		ownKeys(target) {
			historicalReads += 1;
			return Reflect.ownKeys(target);
		},
	});
	const runtime = createSoundscaperProjectRuntimeSelection();
	const history = { ...opened, undoStack: [{ ...entry, project }, ...remaining] };
	const changed = runtime.executeCommand(history, { type: 'project/rename', title: 'First edit' });
	const firstReads = historicalReads;
	assert.ok(firstReads > 0);
	const next = runtime.executeCommand(changed, { type: 'project/rename', title: 'Second edit' });
	assert.equal(next.present.title, 'Second edit');
	assert.equal(historicalReads, firstReads);
});

test('an undo document with a mutable descendant is revalidated even when its root is frozen', () => {
	const opened = historyWith(['user-a']);
	const entry = opened.undoStack[0];
	const project = Object.freeze(structuredClone(entry.project));
	const history = { ...opened, undoStack: [{ ...entry, project }] };
	const runtime = createSoundscaperProjectRuntimeSelection();
	runtime.executeCommand(history, { type: 'project/rename', title: 'First edit' });
	Object.assign(project.tracks[0], { type: 'unsupported-track' });
	assert.throws(() => runtime.executeCommand(history, { type: 'project/rename', title: 'Second edit' }), /track/iu);
});

function freezeTree<Document extends object>(document: Document) {
	for (const child of Object.values(document) as unknown[]) if (child && typeof child === 'object') freezeTree(child);
	return Object.freeze(document);
}

function addMacroSteps(opened: SoundscaperProjectHistory) {
	let current = opened;
	for (let index = 0; index < LIMIT + 2; index += 1) current = commit(current, `macro-${index}`);
	return current;
}
