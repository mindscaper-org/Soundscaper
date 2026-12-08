/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseCommandAction } from './audio-editor-test-helpers.js';

test('marker renaming retains its composing Enter until the name is complete', async ({ page }) => {
	const editor = await bootEditor(page, '/embed/en/');
	await chooseCommandAction(page, editor, 'Window', 'Markers');
	const panel = editor.getByRole('region', { name: 'Markers', exact: true });
	await panel.getByRole('button', { name: '+ New Marker', exact: true }).click();
	const marker = panel.locator('[data-timeline-annotation]').first();
	const originalLabel = await marker.textContent();
	expect(originalLabel).toBeTruthy();
	await marker.focus();
	await marker.press('F2');
	const input = panel.getByRole('group', { name: 'Edit marker', exact: true }).getByRole('textbox');
	await expect(input).toBeFocused();
	await input.fill('とう');
	const prevented = await input.evaluate(field => {
		const event = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true, isComposing: true });
		field.dispatchEvent(event);
		return event.defaultPrevented;
	});
	expect(prevented).toBe(false);
	await expect(input).toBeFocused();
	await expect(marker).toHaveText(originalLabel);
	await input.fill('東京の場面');
	await input.press('Enter');
	await expect(marker).toHaveText(/^東京の場面/u);
	await chooseCommandAction(page, editor, 'Edit', 'Undo');
	await expect(marker).toHaveText(originalLabel);
	await chooseCommandAction(page, editor, 'Edit', 'Redo');
	await expect(marker).toHaveText(/^東京の場面/u);
});

test('marker renaming accepts Unicode joiners and keeps invalid drafts editable', async ({ page }) => {
	const editor = await bootEditor(page, '/embed/en/');
	await chooseCommandAction(page, editor, 'Window', 'Markers');
	const panel = editor.getByRole('region', { name: 'Markers', exact: true });
	await panel.getByRole('button', { name: '+ New Marker', exact: true }).click();
	const marker = panel.locator('[data-timeline-annotation]').first();
	await marker.press('F2');
	const input = panel.getByRole('textbox', { name: 'Name', exact: true });
	await input.fill('Family 👨‍👩‍👧‍👦');
	await input.press('Enter');
	await expect(marker).toHaveText(/^Family 👨‍👩‍👧‍👦/u);
	await marker.press('F2');
	const invalid = 'Invalid\u202ename';
	await input.fill(invalid);
	await input.press('Enter');
	await expect(input).toHaveValue(invalid);
	await expect(input).toBeFocused();
	expect(await input.evaluate(field => field.validationMessage)).toMatch(/single line/u);
	await input.press('Escape');
	await expect(marker).toHaveText(/^Family 👨‍👩‍👧‍👦/u);
});
