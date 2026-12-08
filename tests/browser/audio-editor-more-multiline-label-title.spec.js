/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseCommandAction, chooseDropdown, chooseNestedCommandAction, disableNativeSavePicker, downloadBytes, importFiles } from './audio-editor-test-helpers.js';

for (const surface of ['timeline', 'manager']) for (const original of ['First line', 'First line\nSecond line']) test(`editing a ${original.includes('\n') ? 'multiline' : 'single-line'} caption in the ${surface} preserves its lines`, async ({ page }) => {
	const editor = await bootEditor(page, '/embed/en/');
	await importFiles(editor, [{ name: 'Two lines.srt', mimeType: 'application/x-subrip',
		buffer: Buffer.from(`1\n00:00:01,000 --> 00:00:02,000\n${original}\n`) }]);
	const marker = editor.locator('[data-label-id]').first();
	await expect(marker).toHaveAttribute('aria-label', `Edit labels: ${original}`);
	let title;
	if (surface === 'timeline') {
		await marker.locator('[data-label-banner]').dblclick();
		title = marker.getByRole('textbox');
		await expect(title).toBeFocused();
		await title.press('Tab');
		await expect(marker).toHaveAttribute('aria-label', `Edit labels: ${original}`);
		await marker.locator('[data-label-banner]').dblclick();
	} else {
		await chooseCommandAction(page, editor, 'Edit', 'Manage labels');
		title = editor.locator('[data-workspace-panel="labels"]').getByRole('textbox', { name: /^Label title:/u });
		await title.focus();
	}
	await title.press('Control+End');
	await title.pressSequentially('!');
	await title.press('Shift+Enter');
	await expect(title).toBeFocused();
	await title.pressSequentially('Third line');
	await title.press('Enter');
	const edited = `${original}!\nThird line`;
	await expect(marker).toHaveAttribute('aria-label', `Edit labels: ${edited}`);
	await chooseCommandAction(page, editor, 'Edit', 'Undo');
	await expect(marker).toHaveAttribute('aria-label', `Edit labels: ${original}`);
	await chooseCommandAction(page, editor, 'Edit', 'Redo');
	await expect(marker).toHaveAttribute('aria-label', `Edit labels: ${edited}`);
});

test('label export identifies duplicate tracks and reports removed WebVTT blank lines', async ({ page }) => {
	await disableNativeSavePicker(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	for (const text of ['0.1\t0.2\tFirst track title\n', '0.4\t0.6\tSecond track title\n']) {
		await importFiles(editor, [{ name: 'Interview.txt', mimeType: 'text/plain', buffer: Buffer.from(text) }]);
	}
	await chooseCommandAction(page, editor, 'Edit', 'Manage labels');
	const panel = editor.locator('[data-workspace-panel="labels"]');
	await expect(panel.getByRole('button', { name: 'Time selection for First track title (0.100–0.200 s)' })).toBeVisible();
	const title = panel.getByRole('textbox', { name: /^Label title:/u }).filter({ hasText: 'Second track title' });
	await title.fill('Second track title\n\nAnother line');
	await title.press('Enter');
	await chooseNestedCommandAction(page, editor, 'File', ['Export other', 'Export labels']);
	const dialog = page.getByRole('dialog', { name: 'Export labels', exact: true });
	await dialog.getByRole('checkbox', { name: 'Interview (track 1)', exact: true }).uncheck();
	await expect(dialog.getByRole('checkbox', { name: 'Interview (track 2)', exact: true })).toBeChecked();
	await chooseDropdown(page, dialog.getByRole('group', { name: 'Format', exact: true }), 'As WebVTT');
	const pending = page.waitForEvent('download');
	await dialog.getByRole('button', { name: 'Export labels', exact: true }).click();
	const text = Buffer.from(await downloadBytes(await pending)).toString('utf8');
	expect(text).toContain('Second track title\nAnother line');
	expect(text).not.toContain('First track title');
	await expect(editor.locator('[data-status]')).toContainText('The subtitle file omits blank lines within labels.');
});
