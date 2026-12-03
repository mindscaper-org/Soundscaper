/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test } from './audio-editor-test-fixtures.js';
import { addMidiNote, observeMidiNoteAuditions, pianoRollGrid } from './audio-editor-midi-controls.js';
import { bootEditor, chooseNestedCommandAction, importFiles } from './audio-editor-test-helpers.js';

test('undoing a newly added MIDI note during its held drag retires the obsolete edit', async ({ page }) => {
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await importFiles(editor, [{ name: 'undo-drag.mid', mimeType: 'audio/midi', buffer: Buffer.from('4d546864000000060000000101e04d54726b0000001400ff510307a12000904064836080400000ff2f00', 'hex') }]);
	await chooseNestedCommandAction(page, editor, 'Window', ['Piano roll (beta)']);
	const panel = editor.getByLabel('Piano roll (beta)', { exact: true });
	const grid = pianoRollGrid(panel);
	const auditions = await observeMidiNoteAuditions(page);
	await addMidiNote(panel);
	await expect.poll(auditions).toBe(1);
	const note = panel.locator('.note-rect[data-note-id="2"]');
	await note.hover();
	const bounds = await note.boundingBox();
	if (!bounds) throw new Error('Note is not visible');
	const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
	await note.dispatchEvent('mousedown', { button: 0, buttons: 1, clientX: x, clientY: y });
	await expect(grid).toHaveCSS('cursor', 'grabbing');
	await expect.poll(auditions).toBe(2);
	await grid.dispatchEvent('mousemove', { buttons: 1, clientX: x + 25, clientY: y });
	await expect(note).toHaveCSS('left', '25px');
	await grid.press('ControlOrMeta+z');
	await expect(note).toHaveCount(0);
	await grid.dispatchEvent('mousemove', { buttons: 1, clientX: x + 50, clientY: y });
	await grid.dispatchEvent('mouseup', { button: 0, clientX: x + 50, clientY: y });
	await expect(note).toHaveCount(0);
	await expect(editor.getByText(/MIDI note .* is missing\./u)).toHaveCount(0);
});
