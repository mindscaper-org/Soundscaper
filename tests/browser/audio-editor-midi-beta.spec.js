/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test, toneA } from './audio-editor-test-fixtures.js';
import { pianoRollGrid, addMidiNote, midiInstrument, midiInstrumentLabel, selectMidiOption, expectMidiOptionCount } from './audio-editor-midi-controls.js';
import { parseMidiFile } from '../../src/common/editor/midi-file.ts';
import {
	bootEditor, chooseNestedCommandAction, clickClipInterior, clipByName, collectClientErrors,
	disableNativeSavePicker, downloadBytes, importFiles, waitForEditor,
} from './audio-editor-test-helpers.js';

const noteFile = {
	name: 'quarter-note.mid', mimeType: 'audio/midi',
	buffer: Buffer.from('4d546864000000060000000101e04d54726b0000001400ff510307a12000903c648360803c0000ff2f00', 'hex'),
};

async function openPianoRoll(page, editor) {
	await chooseNestedCommandAction(page, editor, 'Window', ['Piano roll (beta)']);
	return editor.getByRole('group', { name: 'Note editor', exact: true });
}

test.describe('beta MIDI editing and shared transport', () => {
	test.use({ viewport: { width: 1440, height: 1000 } });

	test('adds MIDI only through Tracks, edits notes in the optional piano roll and plays with audio', async ({ page }) => {
		const errors = collectClientErrors(page);
		const editor = await bootEditor(page, '/embed/en/');
		await expect(editor.getByRole('group', { name: 'Note editor', exact: true })).toHaveCount(0);
		await importFiles(editor, [toneA]);
		await editor.getByRole('button', { name: 'Add track', exact: true }).click();
		const flyout = page.locator('.add-track-flyout');
		await expect(flyout).toBeVisible();
		await expect(flyout.getByRole('menuitem', { name: /MIDI/u })).toHaveCount(0);
		await page.keyboard.press('Escape');
		await chooseNestedCommandAction(page, editor, 'Tracks', ['Add new track', 'MIDI track (beta)']);
		await expect(editor.getByRole('group', { name: 'Note editor', exact: true })).toHaveCount(0);
		const noteEditor = await openPianoRoll(page, editor);
		const panel = editor.getByLabel('Piano roll (beta)', { exact: true });
		await addMidiNote(panel);
		await expect(noteEditor.getByRole('spinbutton', { name: 'Pitch (MIDI number)', exact: true })).toHaveValue('60');
		await noteEditor.getByRole('spinbutton', { name: 'Velocity', exact: true }).fill('85');
		await expect(noteEditor.getByRole('spinbutton', { name: 'Velocity', exact: true })).toHaveValue('85');
		await selectMidiOption(page, midiInstrument(editor), 'square');
		await expect(midiInstrument(editor)).toContainText(midiInstrumentLabel('square'));
		await editor.getByRole('button', { name: 'Play', exact: true }).click();
		await expect(editor.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
		await editor.getByRole('button', { name: 'Stop', exact: true }).click();
		await pianoRollGrid(panel).press('Delete');
		await expect(noteEditor.getByRole('spinbutton', { name: 'Pitch (MIDI number)', exact: true })).toBeDisabled();
		await editor.getByRole('button', { name: 'Undo', exact: true }).click();
		await expect(noteEditor.getByRole('spinbutton', { name: 'Pitch (MIDI number)', exact: true })).toHaveValue('60');
		await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
		await page.reload({ waitUntil: 'domcontentloaded' });
		const restored = await waitForEditor(page);
		await clickClipInterior(page, clipByName(restored, 'MIDI track (beta)'));
		const restoredNotes = restored.getByRole('group', { name: 'Note editor', exact: true });
		if (!await restoredNotes.isVisible()) await openPianoRoll(page, restored);
		await selectMidiOption(page, restoredNotes.getByRole('combobox', { name: 'Selected note', exact: true }), 1);
		await expect(restoredNotes.getByRole('spinbutton', { name: 'Velocity', exact: true })).toHaveValue('85');
		await expect(midiInstrument(restored)).toContainText(midiInstrumentLabel('square'));
		expect(errors).toEqual([]);
	});

	test('imports MIDI through the shared picker and exports MIDI and Allegro from Export other', async ({ page }) => {
		await disableNativeSavePicker(page);
		const errors = collectClientErrors(page);
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [noteFile]);
		const noteEditor = await openPianoRoll(page, editor);
		await selectMidiOption(page, noteEditor.getByRole('combobox', { name: 'Selected note', exact: true }), 1);
		await expect(noteEditor.getByRole('spinbutton', { name: 'Pitch (MIDI number)', exact: true })).toHaveValue('60');
		for (const [label, extension] of [['Export MIDI (beta)', '.mid'], ['Export Allegro (beta)', '.gro']]) {
			const downloading = page.waitForEvent('download');
			await chooseNestedCommandAction(page, editor, 'File', ['Export other', label]);
			const download = await downloading;
			expect(download.suggestedFilename().endsWith(extension)).toBe(true);
			const bytes = await downloadBytes(download);
			await download.delete();
			expect(bytes.byteLength).toBeGreaterThan(20);
			if (extension === '.mid') expect(Buffer.from(bytes).subarray(0, 4).toString('ascii')).toBe('MThd');
			else {
				const clips = editor.getByRole('group', { name: / clip(?:,|$)/u });
				await importFiles(editor, [{ name: 'roundtrip.gro', mimeType: 'text/plain', buffer: Buffer.from(bytes) }]);
				await expect(clips).toHaveCount(2);
				await clickClipInterior(page, clips.last());
				await selectMidiOption(page, noteEditor.getByRole('combobox', { name: 'Selected note', exact: true }), 1);
				await expect(noteEditor.getByRole('spinbutton', { name: 'Pitch (MIDI number)', exact: true })).toHaveValue('60');
			}
		}
		expect(errors).toEqual([]);
	});

	test('draws MIDI note timing and pitch in the timeline and updates after a piano-roll edit', async ({ page }) => {
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [{
			name: 'two-notes.mid', mimeType: 'audio/midi',
			buffer: Buffer.from('4d546864000000060000000101e04d54726b0000001f00ff510307a12000903c648170803c00817090486481708048008170ff2f00', 'hex'),
		}]);
		const clip = editor.getByRole('group', { name: /^MIDI 1 clip(?:,|$)/u });
		const canvas = clip.locator('canvas');
		await expect(canvas).toBeVisible();
		const noteRows = (fractions) => canvas.evaluate((element, positions) => {
			const context = element.getContext('2d');
			return positions.map(position => {
				const x = Math.floor(position * element.width);
				const pixels = context.getImageData(x, 0, 1, element.height).data;
				for (let y = 1; y < element.height; y++) {
					if (pixels.slice(y * 4, y * 4 + 4).some((byte, index) => byte !== pixels[index])) return y;
				}
				return -1;
			});
		}, fractions);
		await expect.poll(async () => {
			const [low, gap, high, tail] = await noteRows([0.125, 0.375, 0.625, 0.875]);
			return [low > high, high > 0, gap, tail];
		}).toEqual([true, true, -1, -1]);
		const noteEditor = await openPianoRoll(page, editor);
		await selectMidiOption(page, noteEditor.getByRole('combobox', { name: 'Selected note', exact: true }), 2);
		const start = noteEditor.getByRole('spinbutton', { name: 'Note start (seconds)', exact: true });
		await start.fill('0.75');
		await start.press('Enter');
		await expect.poll(async () => {
			const [previous, moved] = await noteRows([0.625, 0.875]);
			return [previous, moved > 0];
		}).toEqual([-1, true]);
		await editor.getByRole('button', { name: 'Undo', exact: true }).click();
		await expect.poll(async () => {
			const [original, tail] = await noteRows([0.625, 0.875]);
			return [original > 0, tail];
		}).toEqual([true, -1]);
		await clip.locator('.clip-header').click();
		const loop = clip.getByRole('slider', { name: 'Looped clip length', exact: true });
		await loop.press('ArrowRight');
		await expect.poll(async () => {
			const [low, high, repeatedLow, repeatedHigh, rest] = await noteRows([0.0625, 0.3125, 0.5625, 0.8125, 0.9375]);
			return [low > high, high > 0, repeatedLow === low, repeatedHigh === high, rest];
		}).toEqual([true, true, true, true, -1]);
	});

	test('drawing notes with triplets enabled uses the selected triplet length', async ({ page }) => {
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [noteFile]);
		const noteEditor = await openPianoRoll(page, editor);
		const panel = editor.getByLabel('Piano roll (beta)', { exact: true });
		await panel.getByRole('checkbox', { name: 'Triplets', exact: true }).check();
		const grid = panel.getByRole('group', { name: 'Piano roll notes', exact: true });
		await grid.click({ position: { x: 171, y: 76 } });
		await expect(noteEditor.getByRole('spinbutton', { name: 'Pitch (MIDI number)', exact: true })).toHaveValue('62');
		await expect(noteEditor.getByRole('spinbutton', { name: 'Note duration (seconds)', exact: true })).toHaveValue(String(1 / 12));
	});

	test('clicking a piano-roll note routes Delete to notes after using the note controls', async ({ page }) => {
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [noteFile]);
		const noteEditor = await openPianoRoll(page, editor);
		const panel = editor.getByLabel('Piano roll (beta)', { exact: true });
		await addMidiNote(panel, 4, 72);
		const notes = noteEditor.getByRole('combobox', { name: 'Selected note', exact: true });
		await expectMidiOptionCount(page, notes, 3);
		const note = panel.locator('.note-rect[data-note-id="1"]');
		await note.click();
		await expect(note).toHaveClass(/note-rect--selected/u);
		const grid = pianoRollGrid(panel);
		await expect(grid).toBeFocused();
		await grid.press('Delete');
		await expect(panel.locator('.note-rect[data-note-id]:not([data-note-id^="-"])')).toHaveCount(1);
		await expectMidiOptionCount(page, notes, 2);
	});

	test('resizing selected notes preserves the group for the next Delete', async ({ page }) => {
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [noteFile]);
		const noteEditor = await openPianoRoll(page, editor);
		const panel = editor.getByLabel('Piano roll (beta)', { exact: true });
		await addMidiNote(panel, 4, 72);
		await expectMidiOptionCount(page, noteEditor.getByRole('combobox', { name: 'Selected note', exact: true }), 3);
		await panel.locator('.note-rect[data-note-id="1"]').click();
		await expect(pianoRollGrid(panel)).toBeFocused();
		await page.keyboard.press('ControlOrMeta+a');
		const note = panel.locator('.note-rect[data-note-id="2"]');
		await expect(panel.locator('.note-rect--selected')).toHaveCount(2);
		await note.hover();
		const bounds = await note.boundingBox();
		if (!bounds) throw new Error('The added note is outside the grid.');
		const position = { x: bounds.width - 2, y: bounds.height / 2 };
		await note.hover({ position });
		await expect(note).toHaveCSS('cursor', 'ew-resize');
		const duration = noteEditor.getByRole('spinbutton', { name: 'Note duration (seconds)', exact: true });
		await page.mouse.down();
		await page.mouse.move(bounds.x + position.x + 25, bounds.y + position.y, { steps: 3 });
		await expect(duration).toHaveValue('0.75');
		await page.mouse.up();
		await expect(duration).toHaveValue('0.75');
		await page.keyboard.press('Delete');
		await expectMidiOptionCount(page, noteEditor.getByRole('combobox', { name: 'Selected note', exact: true }), 1);
	});

	test('typing a complete pitch value keeps every digit while editing a note', async ({ page }) => {
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [noteFile]);
		const noteEditor = await openPianoRoll(page, editor);
		await selectMidiOption(page, noteEditor.getByRole('combobox', { name: 'Selected note', exact: true }), 1);
		const pitch = noteEditor.getByRole('spinbutton', { name: 'Pitch (MIDI number)', exact: true });
		await pitch.focus();
		await pitch.press('ControlOrMeta+a');
		await pitch.pressSequentially('67', { delay: 30 });
		await expect(pitch).toHaveValue('67');
		await pitch.press('Tab');
		await expect(pitch).toHaveValue('67');
	});

	test('the note start field shows the authored frame after rounding a sub-sample edit', async ({ page }) => {
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [noteFile]);
		const noteEditor = await openPianoRoll(page, editor);
		await selectMidiOption(page, noteEditor.getByRole('combobox', { name: 'Selected note', exact: true }), 1);
		const start = noteEditor.getByRole('spinbutton', { name: 'Note start (seconds)', exact: true });
		await expect(start).toHaveValue('0');
		await start.fill('0.000001');
		await start.press('Enter');
		await expect(start).toHaveValue('0');
	});

	test('an auxiliary mouse button leaves the active MIDI note drag in control', async ({ page }) => {
		await disableNativeSavePicker(page);
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [noteFile]);
		const noteEditor = await openPianoRoll(page, editor);
		const start = noteEditor.getByRole('spinbutton', { name: 'Note start (seconds)', exact: true });
		const panel = editor.getByLabel('Piano roll (beta)', { exact: true });
		const note = panel.locator('.note-rect[data-note-id="1"]');
		await note.hover();
		const bounds = await note.boundingBox();
		if (!bounds) throw new Error('The imported MIDI note is outside the grid.');
		const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
		await page.mouse.down();
		await page.mouse.move(x + 50, y, { steps: 3 });
		await expect(start).toHaveValue('0.5');
		await page.mouse.down({ button: 'right' });
		await page.mouse.up({ button: 'right' });
		await page.mouse.move(x + 75, y, { steps: 3 });
		await expect(start).toHaveValue('0.75');
		await page.mouse.up();
		const downloading = page.waitForEvent('download');
		await chooseNestedCommandAction(page, editor, 'File', ['Export other', 'Export MIDI (beta)']);
		const download = await downloading;
		const midi = parseMidiFile(await downloadBytes(download), { sampleRate: 48_000 });
		await download.delete();
		expect(midi.tracks.flatMap(track => track.notes.map(note => note.startFrame))).toEqual([36_000]);
		await expect(start).toHaveValue('0.75');
	});

	test('select all notes also works with Caps Lock active', async ({ page }) => {
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [noteFile]);
		const noteEditor = await openPianoRoll(page, editor);
		const panel = editor.getByLabel('Piano roll (beta)', { exact: true });
		await addMidiNote(panel, 4, 72);
		await expectMidiOptionCount(page, noteEditor.getByRole('combobox', { name: 'Selected note', exact: true }), 3);
		const note = panel.locator('.note-rect[data-note-id="1"]');
		await note.click();
		await expect(note).toHaveClass(/note-rect--selected/u);
		const grid = pianoRollGrid(panel);
		await expect(grid).toBeFocused();
		await grid.press('ControlOrMeta+A');
		await expect(panel.locator('.note-rect--selected')).toHaveCount(2);
		await grid.press('Delete');
		await expect(panel.locator('.note-rect[data-note-id]:not([data-note-id^="-"])')).toHaveCount(0);
		await expectMidiOptionCount(page, noteEditor.getByRole('combobox', { name: 'Selected note', exact: true }), 1);
	});

	test('computer keyboard shortcuts work immediately after enabling the keyboard', async ({ page }) => {
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [noteFile]);
		await openPianoRoll(page, editor);
		const panel = editor.getByLabel('Piano roll (beta)', { exact: true });
		await panel.getByRole('checkbox', { name: 'Computer keyboard', exact: true }).check();
		await page.keyboard.press('x');
		await expect(panel.getByRole('spinbutton', { name: 'Keyboard octave', exact: true })).toHaveValue('4');
	});

	test('typing the lowest keyboard octave preserves its minus sign', async ({ page }) => {
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [noteFile]);
		await openPianoRoll(page, editor);
		const panel = editor.getByLabel('Piano roll (beta)', { exact: true });
		await panel.getByRole('checkbox', { name: 'Computer keyboard', exact: true }).check();
		const octave = panel.getByRole('spinbutton', { name: 'Keyboard octave', exact: true });
		await octave.focus();
		await octave.press('ControlOrMeta+a');
		await octave.pressSequentially('-1', { delay: 30 });
		await octave.press('Tab');
		await expect(octave).toHaveValue('-1');
	});

	test('MIDI note fields leave Enter and Escape to an active input method', async ({ page }) => {
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [noteFile]);
		const noteEditor = await openPianoRoll(page, editor);
		await selectMidiOption(page, noteEditor.getByRole('combobox', { name: 'Selected note', exact: true }), 1);
		const pitch = noteEditor.getByRole('spinbutton', { name: 'Pitch (MIDI number)', exact: true });
		await pitch.fill('67');
		for (const key of ['Enter', 'Escape']) {
			const prevented = await pitch.evaluate((input, key) => {
				const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, isComposing: true });
				input.dispatchEvent(event);
				return event.defaultPrevented;
			}, key);
			expect(prevented).toBe(false);
			await expect(pitch).toBeFocused();
			await expect(pitch).toHaveValue('67');
		}
		await pitch.press('Enter');
		await expect(pitch).toHaveValue('67');
	});
});
