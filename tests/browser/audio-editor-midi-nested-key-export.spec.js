/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test } from './audio-editor-test-fixtures.js';
import { addMidiNote, selectMidiOption, expectMidiOptionCount } from './audio-editor-midi-controls.js';
import { bootEditor, chooseNestedCommandAction, commitInput, disableNativeSavePicker, downloadBytes } from './audio-editor-test-helpers.js';
import { persistedProject } from './helpers/complex-editing-workflows.js';
import { parseAllegroFile } from '../../src/common/editor/allegro-file.ts';
import { readMidiClip } from '../../src/common/editor/midi-model.ts';

test('nested same-key notes refuse misleading MIDI and remain exportable as Allegro', async ({ page }) => {
	await disableNativeSavePicker(page);
	const editor = await bootEditor(page, '/embed/en/');
	await chooseNestedCommandAction(page, editor, 'Tracks', ['Add new track', 'MIDI track (beta)']);
	await chooseNestedCommandAction(page, editor, 'Window', ['Piano roll (beta)']);
	const panel = editor.getByLabel('Piano roll (beta)', { exact: true });
	const fields = editor.getByRole('group', { name: 'Note editor', exact: true });
	const select = fields.getByRole('combobox', { name: 'Selected note', exact: true });
	const pitch = fields.getByRole('spinbutton', { name: 'Pitch (MIDI number)', exact: true });
	await addMidiNote(panel);
	await expect(pitch).toHaveValue('60');
	await expectMidiOptionCount(page, select, 2);
	const duration = fields.getByRole('spinbutton', { name: 'Note duration (seconds)', exact: true });
	await commitInput(duration, '0.5');
	await expect(duration).toHaveValue('0.5');
	await addMidiNote(panel, 14, 40);
	await expect(pitch).toHaveValue('61');
	await commitInput(pitch, '60');
	await expect(pitch).toHaveValue('60');
	await expectMidiOptionCount(page, select, 3);
	const start = fields.getByRole('spinbutton', { name: 'Note start (seconds)', exact: true });
	await commitInput(start, '0.125');
	await commitInput(duration, '0.125');
	const velocity = fields.getByRole('spinbutton', { name: 'Velocity', exact: true });
	await commitInput(velocity, '60');
	await expect(start).toHaveValue('0.125');
	await expect(duration).toHaveValue('0.125');
	await expect(velocity).toHaveValue('60');
	const projectId = await editor.getAttribute('data-project-id');
	const noteValues = ({ pitch, startFrame, durationFrames, velocity }) => [pitch, startFrame, durationFrames, velocity];
	const expectedNotes = [[60, 0, 24_000, 100], [60, 6000, 6000, 60]];
	// Export should read the committed same-key notes after the field drafts settle.
	await expect.poll(async () => {
		const project = await persistedProject(page, projectId);
		return project?.clips.flatMap(clip => readMidiClip(clip)?.notes ?? []).map(noteValues);
	}).toEqual(expectedNotes);
	const downloads = [];
	page.on('download', download => downloads.push(download));
	await chooseNestedCommandAction(page, editor, 'File', ['Export other', 'Export MIDI (beta)']);
	await expect(page.locator('[data-editor-toast="workspace-error"]')).toContainText(
		'MIDI export cannot preserve overlapping notes on the same MIDI key. Export Allegro or save the native project.');
	expect(downloads).toHaveLength(0);
	await selectMidiOption(page, select, 1);
	await expect(duration).toHaveValue('0.5');
	await selectMidiOption(page, select, 2);
	await expect(start).toHaveValue('0.125');
	await expect(duration).toHaveValue('0.125');
	const [download] = await Promise.all([
		page.waitForEvent('download'),
		chooseNestedCommandAction(page, editor, 'File', ['Export other', 'Export Allegro (beta)']),
	]);
	const bytes = await downloadBytes(download);
	await download.delete();
	const reopened = parseAllegroFile(new TextDecoder().decode(bytes), { sampleRate: 48_000 }).tracks.flatMap(track => track.notes);
	expect(reopened.map(noteValues)).toEqual(expectedNotes);
});
