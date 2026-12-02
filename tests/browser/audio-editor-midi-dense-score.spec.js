/* SPDX-License-Identifier: AGPL-3.0-only */

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { readMidiClip } from '../../src/common/editor/midi-model.ts';
import { denseMidiScoreFixture } from '../helpers/dense-midi-score-fixture.ts';
import { expect, test } from './audio-editor-test-fixtures.js';
import { pianoRoll, pianoRollGrid } from './audio-editor-midi-controls.js';
import { bootEditor, chooseNestedCommandAction, clipByName, importFiles } from './audio-editor-test-helpers.js';
import { persistedProject } from './helpers/complex-editing-workflows.js';

test('an imported dense MIDI score can be edited and undone in the Piano roll', async ({ page }, testInfo) => {
	test.slow();
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	const file = testInfo.outputPath('Dense score.mid');
	await mkdir(dirname(file), { recursive: true });
	await writeFile(file, denseMidiScoreFixture());
	await importFiles(editor, file);
	const clip = clipByName(editor, 'Dense score');
	await expect(clip).toBeVisible();
	const projectId = await editor.getAttribute('data-project-id');
	const clipId = await clip.getAttribute('data-clip-id');
	await chooseNestedCommandAction(page, editor, 'Window', ['Piano roll (beta)']);
	const notes = editor.getByRole('group', { name: 'Note editor', exact: true });
	const picker = notes.getByRole('combobox', { name: 'Selected note', exact: true });
	const list = page.getByRole('listbox', { name: 'Selected note', exact: true });
	await expect(list).toHaveCount(0);
	await picker.press('Enter');
	await expect(picker).toBeFocused();
	await expect(list).toBeVisible();
	expect(await list.getByRole('option').count()).toBeLessThan(20);
	await picker.press('End');
	const lastNote = list.getByRole('option').last();
	await expect(lastNote).toHaveAttribute('aria-posinset', '25001');
	await expect(picker).toHaveAttribute('aria-activedescendant', await lastNote.getAttribute('id'));
	await picker.press('Enter');
	await expect(list).toHaveCount(0);
	const pitch = notes.getByRole('spinbutton', { name: 'Pitch (MIDI number)', exact: true });
	await expect(pitch).toHaveValue('72');
	await pitch.press('ControlOrMeta+a');
	await pitch.pressSequentially('73');
	await pitch.press('Enter');
	// The draft shows 73 before the asynchronous history entry is committed.
	await expect.poll(async () => {
		const project = await persistedProject(page, projectId);
		return readMidiClip(project?.clips.find(clip => clip.id === clipId))?.notes.at(-1)?.pitch;
	}, { timeout: 15_000 }).toBe(73);
	await editor.getByRole('button', { name: 'Undo', exact: true }).click();
	await expect(pitch).toHaveValue('72');
	await editor.getByRole('button', { name: 'Redo', exact: true }).click();
	await expect(pitch).toHaveValue('73');
	await picker.press('Enter');
	await list.hover();
	await page.mouse.wheel(0, -1300);
	await expect(list.getByRole('option').last()).not.toHaveAttribute('aria-posinset', '25001');
	await picker.press('End');
	await expect(list.getByRole('option').last()).toHaveAttribute('aria-posinset', '25001');
	await picker.press('Home');
	const firstNote = list.getByRole('option').nth(1);
	await expect(firstNote).toHaveAttribute('aria-posinset', '2');
	await firstNote.click();
	await expect(list).toHaveCount(0);
	await expect(pitch).toHaveValue('48');
	await picker.press('Enter');
	await expect(list).toBeVisible();
	await pianoRollGrid(pianoRoll(editor)).focus();
	await expect(list).toHaveCount(0);
});
