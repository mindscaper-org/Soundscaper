/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createSoundscaperProjectRuntimeSelection } from '../src/soundscaper/editor-project-runtime-selection.ts';

const CREATED_AT = '2026-08-28T10:00:00.000Z';
const EDITED_AT = '2026-08-28T10:01:00.000Z';
const UNDONE_AT = '2026-08-28T10:02:00.000Z';
const REDONE_AT = '2026-08-28T10:03:00.000Z';

void test('the selected Soundscaper edit path takes no separate pre-history command snapshot', context => {
	const runtime = createSoundscaperProjectRuntimeSelection();
	const initial = runtime.createHistory(runtime.createProject({ title: 'Original', now: CREATED_AT }));
	const title = 'Owned project rename with an exact title';
	const command = { type: 'project/rename', title };
	const define = Object.defineProperty;
	let titleCopies = 0;
	const observation = context.mock.method(Object, 'defineProperty', (object: object, key: PropertyKey, options: PropertyDescriptor) => {
		if (key === 'title' && options.value === title) titleCopies += 1;
		return define(object, key, options);
	});
	let edited;
	try { edited = runtime.executeCommand(initial, command, { now: EDITED_AT }); }
	finally { observation.mock.restore(); }
	command.title = 'Later caller edit';
	assert.equal(edited.present.title, title);
	assert.deepEqual(edited.undoStack[0]?.command, { type: 'project/rename', title });
	const undone = runtime.undo(edited, { now: UNDONE_AT });
	assert.equal(undone.present.title, 'Original');
	assert.equal(runtime.redo(undone, { now: REDONE_AT }).present.title, title);
	assert.equal(titleCopies, 2);
	const unsafe = { type: 'project/rename', get title(): never { throw new Error('command admission must not invoke getters'); } };
	assert.throws(() => runtime.executeCommand(initial, unsafe, { now: EDITED_AT }), /own enumerable data property/u);
});
