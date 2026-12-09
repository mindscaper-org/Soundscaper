/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test, toneA } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseCommandAction, chooseNestedCommandAction, importFiles } from './audio-editor-test-helpers.js';

test('creating a loop that selects audio releases the previous annotation selection', async ({ page }) => {
	const editor = await bootEditor(page, '/embed/en/');
	await importFiles(editor, [toneA]);
	await chooseCommandAction(page, editor, 'Select', 'Select all');
	await chooseCommandAction(page, editor, 'Window', 'Markers');
	const panel = editor.getByRole('region', { name: 'Markers', exact: true });
	await panel.getByRole('button', { name: '+ New Marker', exact: true }).click();
	await chooseCommandAction(page, editor, 'View', 'Markers');
	const region = editor.getByRole('listbox', { name: 'Markers and named regions', exact: true }).getByRole('option');
	await region.click();
	await expect(region).toHaveAttribute('aria-selected', 'true');
	await chooseNestedCommandAction(page, editor, 'Select', ['Loop region', 'Creating a loop also selects audio']);
	await chooseNestedCommandAction(page, editor, 'Select', ['Loop region', 'Set loop to selection']);
	await expect(region).toHaveAttribute('aria-selected', 'false');
	await expect(editor.getByRole('group', { name: 'Selection end', exact: true }).locator('.timecode__display')).toHaveText('00h00m00.800s');
});

test('enabling selection follows loop keeps the current spectral audition available', async ({ page }) => {
	const editor = await bootEditor(page, '/embed/en/');
	await importFiles(editor, [toneA]);
	await chooseCommandAction(page, editor, 'Select', 'Select all');
	await chooseNestedCommandAction(page, editor, 'Select', ['Loop region', 'Set loop to selection']);
	await editor.getByRole('button', { name: 'Spectrogram', exact: true }).click();
	await chooseNestedCommandAction(page, editor, 'Effect', ['Spectral editing', 'Spectral box select']);
	const dialog = page.getByRole('dialog', { name: 'Spectral selection', exact: true });
	await dialog.getByRole('textbox', { name: /^Minimum frequency \(Hz\)/u }).fill('300');
	await dialog.getByRole('textbox', { name: /^Maximum frequency \(Hz\)/u }).fill('900');
	await dialog.getByRole('button', { name: 'Select range', exact: true }).click();
	await expect(dialog).toBeHidden();
	await chooseNestedCommandAction(page, editor, 'Select', ['Loop region', 'Creating a loop also selects audio']);
	await editor.locator('[data-transport="play"]').getByRole('button', { name: 'Play options', exact: true }).click();
	const menu = page.getByRole('menu', { name: 'Play options', exact: true });
	await expect(menu.getByRole('menuitem', { name: 'Play selected frequencies', exact: true })).toHaveAttribute('aria-disabled', 'false');
});
