/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseNestedCommandAction, importFiles } from './audio-editor-test-helpers.js';

test('piano-roll note editing surface remains reachable in a narrow editor', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await importFiles(editor, [{ name: 'narrow.mid', mimeType: 'audio/midi', buffer: Buffer.from('4d546864000000060000000101e04d54726b0000001400ff510307a12000903c648360803c0000ff2f00', 'hex') }]);
	await chooseNestedCommandAction(page, editor, 'Window', ['Piano roll (beta)']);
	const panel = editor.getByLabel('Piano roll (beta)', { exact: true });
	const grid = panel.locator('.kw-audio-editor__piano-roll-notes > [tabindex="0"]');
	await grid.scrollIntoViewIfNeeded();
	await expect(grid).toBeInViewport({ ratio: 0.9 });
	const note = panel.locator('.note-rect[data-note-id="1"]');
	await expect(note).toBeInViewport({ ratio: 0.9 });
	const bounds = await note.boundingBox();
	if (!bounds) throw new Error('Note drawing surface is unavailable');
	const x = bounds.x + bounds.width / 2;
	const y = bounds.y + bounds.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	try {
		await expect(grid).toHaveCSS('cursor', 'grabbing');
		// Keep moving inside the target snap cell until Chromium delivers an update.
		let offset = 24;
		await expect.poll(async () => {
			await page.mouse.move(x + offset, y);
			offset = offset === 24 ? 26 : 24;
			return note.evaluate(element => element.style.left);
		}).toBe('25px');
	} finally {
		await page.mouse.up();
	}
	await expect(panel.getByRole('spinbutton', { name: 'Note start (seconds)', exact: true })).toHaveValue('0.25');
});
