/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseCommandAction } from './audio-editor-test-helpers.js';

test('the macro step grid uses one tab stop and reorders from the keyboard', async ({ page }) => {
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await chooseCommandAction(page, editor, 'Tools', 'Macro manager');
	const manager = page.getByRole('dialog', { name: 'Macro manager', exact: true });
	await manager.locator('[data-macro-import-file]').setInputFiles({
		name: 'steps.txt', mimeType: 'text/plain', buffer: Buffer.from('Echo:\nInvert:\n'),
	});
	const grid = manager.getByRole('grid', { name: 'Macro steps', exact: true });
	const echo = grid.getByRole('row', { name: 'Echo', exact: true });
	const invert = grid.getByRole('row', { name: 'Invert', exact: true });
	const echoEffect = echo.getByRole('button', { name: 'Select effect', exact: true });
	const addEffect = manager.getByRole('button', { name: 'Add effect', exact: true });
	await manager.getByRole('textbox', { name: 'Macro name', exact: true }).focus();
	await page.keyboard.press('Tab');
	await expect(echoEffect).toBeFocused();
	await page.keyboard.press('ArrowRight');
	await expect(echo.getByRole('button', { name: 'Effect settings', exact: true })).toBeFocused();
	await page.keyboard.press('ArrowDown');
	const settings = invert.getByRole('button', { name: 'Effect settings', exact: true });
	await expect(settings).toBeFocused();
	await page.keyboard.press('Tab');
	await expect(addEffect).toBeFocused();
	await page.keyboard.press('Shift+Tab');
	await expect(settings).toBeFocused();
	await page.keyboard.press('Control+ArrowUp');
	await expect(grid.getByRole('row').first()).toHaveAccessibleName('Invert');
	await expect(settings).toBeFocused();
	await page.keyboard.press('End');
	const reorder = invert.getByRole('button', { name: 'Press Enter to reorder effect', exact: true });
	await expect(reorder).toBeFocused();
	await page.keyboard.press('Enter');
	const moving = invert.getByRole('button', { name: 'Moving effect — use Up/Down arrows, Escape to stop', exact: true });
	await expect(moving).toBeFocused();
	await page.keyboard.press('ArrowDown');
	await expect(grid.getByRole('row').last()).toHaveAccessibleName('Invert');
	await expect(moving).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(reorder).toBeFocused();
	await expect(grid.getByRole('row').last()).toHaveAccessibleName('Invert');
	await page.keyboard.press('Home');
	await expect(invert.getByRole('button', { name: 'Select effect', exact: true })).toBeFocused();
	await page.keyboard.press('Control+Home');
	await expect(echoEffect).toBeFocused();
	await page.keyboard.press('Meta+End');
	await expect(reorder).toBeFocused();
});

test('deleting the final macro program hands keyboard authoring to New program', async ({ page }) => {
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await chooseCommandAction(page, editor, 'Tools', 'Macro manager');
	const manager = page.getByRole('dialog', { name: 'Macro manager', exact: true });
	const create = manager.getByLabel('New program', { exact: true });
	await create.click();
	const remove = manager.getByRole('button', { name: 'Delete program', exact: true });
	await remove.focus();
	await page.keyboard.press('Enter');
	await expect(manager.getByRole('textbox', { name: 'Program', exact: true })).toHaveCount(0);
	await expect(create).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(manager.getByRole('textbox', { name: 'Program', exact: true })).toBeVisible();
	await create.click();
	await remove.focus();
	await page.keyboard.press('Enter');
	await expect(remove).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(create).toBeFocused();
});
