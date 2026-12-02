/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseNestedCommandAction } from './audio-editor-test-helpers.js';

test('every three-eighths piano-roll bar matches the ruler measure line', async ({ page }) => {
	const editor = await bootEditor(page, '/en/');
	await page.locator('[data-sidebar] [data-workspace-select]').selectOption('music');
	await expect(editor).toHaveAttribute('data-workspace-preset', 'music');
	await editor.getByRole('spinbutton', { name: 'Time signature: numerator', exact: true }).fill('3');
	const denominator = editor.getByRole('combobox', { name: 'Time signature: denominator', exact: true });
	await denominator.focus();
	await denominator.selectOption('8');
	await denominator.blur();
	await expect(denominator).toHaveValue('8');
	await page.locator('[data-sidebar] [data-workspace-select]').selectOption('modern');
	await chooseNestedCommandAction(page, editor, 'Tracks', ['Add new track', 'MIDI track (beta)']);
	await chooseNestedCommandAction(page, editor, 'Window', ['Piano roll (beta)']);
	const panel = editor.getByLabel('Piano roll (beta)', { exact: true });
	const canvas = panel.locator('.kw-audio-editor__piano-roll-notes > div[tabindex="0"] > canvas');
	await expect(canvas).toBeVisible();
	await expect.poll(() => canvas.evaluate(element => element.getBoundingClientRect().width)).toBeGreaterThan(180);
	const columns = await canvas.evaluate(element => {
		const context = element.getContext('2d');
		const ratio = element.width / element.getBoundingClientRect().width;
		const y = Math.round(9 * ratio);
		const pixel = x => Array.from(context.getImageData(Math.round(x * ratio), y, 1, 1).data);
		return [75, 150].map(x => ({ line: pixel(x), background: pixel(x + 4) }));
	});
	for (const { line, background } of columns) {
		expect(line[3]).toBe(255);
		expect(line[0] - background[0], 'a measure line contrasts with its lane').toBeGreaterThan(10);
	}
	for (let channel = 0; channel < 3; channel++) {
		expect(Math.abs(columns[0].line[channel] - columns[1].line[channel]),
			'bar 2 and bar 3 have the same emphasis within canvas rounding').toBeLessThanOrEqual(1);
	}
});
