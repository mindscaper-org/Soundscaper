/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test } from './audio-editor-test-fixtures.js';
import { addMidiNote, pianoRollGrid } from './audio-editor-midi-controls.js';
import { bootEditor, chooseNestedCommandAction, importFiles } from './audio-editor-test-helpers.js';

test('undoing a newly added MIDI note during its held drag retires the obsolete edit',async({page})=>{
	const editor=await bootEditor(page,'/embed/en/', { showProjectBin: false });
	await importFiles(editor,[{name:'undo-drag.mid',mimeType:'audio/midi',buffer:Buffer.from('4d546864000000060000000101e04d54726b0000001400ff510307a12000904064836080400000ff2f00','hex')}]);
	await chooseNestedCommandAction(page,editor,'Window',['Piano roll (beta)']);
	const panel=editor.getByLabel('Piano roll (beta)',{exact:true});
	await addMidiNote(panel);
	const note=panel.locator('.note-rect[data-note-id="2"]');
	await note.hover();
	const rect=await note.boundingBox(); expect(rect).not.toBeNull();
	const x=rect.x+rect.width/2,y=rect.y+rect.height/2;
	const grid = pianoRollGrid(panel);
	await page.mouse.down();
	try {
		await expect(grid).toHaveCSS('cursor', 'grabbing');
		await page.mouse.move(x + 26, y, { steps: 2 });
		await expect(note).toHaveCSS('left', '25px');
		await expect(grid).toBeFocused();
		await page.keyboard.press('ControlOrMeta+z');
		await expect(note).toHaveCount(0);
		await page.mouse.move(x + 50, y, { steps: 3 });
	} finally { await page.mouse.up(); }
	await expect(note).toHaveCount(0);
	await expect(editor.getByText(/MIDI note .* is missing\./u)).toHaveCount(0);
});
