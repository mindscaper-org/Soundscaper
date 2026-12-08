/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test } from './audio-editor-test-fixtures.js';
import { pianoRollGrid, selectMidiOption } from './audio-editor-midi-controls.js';
import { bootEditor, chooseNestedCommandAction, importFiles } from './audio-editor-test-helpers.js';
import { persistedProject } from './helpers/complex-editing-workflows.js';
import { writeMidiFile } from '../../src/common/editor/midi-file.ts';
import { readMidiClip } from '../../src/common/editor/midi-model.ts';

async function openNoteGrid(page) {
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	const notes = [
		{ id: 'first', pitch: 60, channel: 0, velocity: 100, startFrame: 12_000, durationFrames: 24_000 },
		{ id: 'second', pitch: 64, channel: 0, velocity: 100, startFrame: 48_000, durationFrames: 12_000 },
	];
	await importFiles(editor, [{ name: 'Keys.mid', mimeType: 'audio/midi', buffer: Buffer.from(writeMidiFile({
		sampleRate: 48_000, tempos: [], signatures: [], tracks: [{ name: 'Keys', notes, events: [] }],
	})) }]);
	await expect(editor).toHaveAttribute('data-clip-count', '1');
	await chooseNestedCommandAction(page, editor, 'Window', ['Piano roll (beta)']);
	const panel = editor.getByLabel('Piano roll (beta)', { exact: true });
	const projectId = await editor.getAttribute('data-project-id');
	await expect(panel).toBeVisible();
	const savedNotes = async () => {
		const project = await persistedProject(page, projectId);
		return project?.clips.flatMap(clip => readMidiClip(clip)?.notes ?? []).map(({ pitch, startFrame }) => [pitch, startFrame]);
	};
	await expect.poll(savedNotes).toEqual([[60, 12_000], [64, 48_000]]);
	return { editor, panel, grid: pianoRollGrid(panel), savedNotes };
}

test('Cut in the piano roll preserves its clip and selected note', async ({ page }) => {
	const { editor, panel, grid, savedNotes } = await openNoteGrid(page);
	await selectMidiOption(page, panel.getByRole('combobox', { name: 'Selected note', exact: true }), 1);
	await grid.focus();
	await expect(grid).toBeFocused();
	await grid.press('ControlOrMeta+x');
	await grid.press('Shift+x');
	await expect(editor).toHaveAttribute('data-clip-count', '1');
	await expect(panel.getByRole('spinbutton', { name: 'Pitch (MIDI number)', exact: true })).toHaveValue('60');
	await expect.poll(savedNotes).toEqual([[60, 12_000], [64, 48_000]]);
	await grid.press('Delete');
	await expect.poll(savedNotes).toEqual([[64, 48_000]]);
	await editor.locator('[data-clip-id] .clip-header').click();
	await page.keyboard.press('ControlOrMeta+x');
	await expect(editor).toHaveAttribute('data-clip-count', '0');
});

test('Escape restores the note before release and leaves the next drag editable', async ({ page }) => {
	const { panel, grid, savedNotes } = await openNoteGrid(page);
	const note = grid.locator('.note-rect[data-note-id="1"]');
	const start = panel.getByRole('spinbutton', { name: 'Note start (seconds)', exact: true });
	const move = async () => {
		const box = await note.boundingBox();
		if (!box) throw new Error('Expected the first note to be visible.');
		const x = box.x + box.width / 2;
		const y = box.y + box.height / 2;
		await page.mouse.move(x, y);
		await page.mouse.down();
		await page.mouse.move(x + 25, y, { steps: 4 });
		await expect(start).toHaveValue('0.5');
	};
	await move();
	try {
		await page.keyboard.press('Escape');
		await expect(start).toHaveValue('0.25');
	} finally {
		await page.mouse.up();
	}
	await expect.poll(savedNotes).toEqual([[60, 12_000], [64, 48_000]]);
	await move();
	await page.mouse.up();
	await expect.poll(savedNotes).toEqual([[60, 24_000], [64, 48_000]]);
});
