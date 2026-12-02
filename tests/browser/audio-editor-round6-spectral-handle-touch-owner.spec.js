/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test, toneA } from './audio-editor-test-fixtures.js';
import { bootEditor, clipByName, getMenuItem, importFiles, openNestedCommandMenu } from './audio-editor-test-helpers.js';

test('a spectral band handle keeps its first native touch adjustment', async ({ page, browserName }) => {
	test.skip(browserName !== 'chromium', 'Native multi-touch uses the Chromium input protocol.');
	const editor = await bootEditor(page, '/embed/en/');
	await importFiles(editor, [toneA]);
	const clip = clipByName(editor, toneA.name);
	await clip.locator('.clip-header').click();
	await editor.getByRole('button', { name: 'Spectrogram', exact: true }).click();
	const row = clip.locator('xpath=ancestor::div[@data-track-row]');
	await expect(row).toHaveAttribute('data-display-mode', 'spectrogram');
	const spectral = await openNestedCommandMenu(page, editor, 'Select', ['Spectral']);
	await getMenuItem(spectral, 'Spectral brush').click();
	await expect(page.getByRole('menu', { name: 'Select', exact: true })).toBeHidden();
	const brush = editor.getByRole('button', { name: 'Spectral brush', exact: true });
	await expect(brush).toBeVisible();
	const surface = await brush.boundingBox();
	expect(surface).not.toBeNull();
	const clipBounds = await clip.boundingBox();
	expect(clipBounds).not.toBeNull();
	// Start inside the real clip and a channel, independently of timeline zoom.
	const start = { x: clipBounds.x + clipBounds.width / 2, y: surface.y + surface.height / 3 };
	await expect(brush).toBeEnabled();
	await brush.hover({ position: { x: start.x - surface.x, y: start.y - surface.y } });
	expect(await brush.evaluate((element, point) => (
		element.ownerDocument.elementFromPoint(point.x, point.y) === element
	), start)).toBe(true);
	await page.mouse.down();
	const draft = brush.locator('.audio-editor-spectral-brush__preview');
	await expect(draft).toBeVisible();
	await page.mouse.move(clipBounds.x + clipBounds.width * 3 / 4, start.y + 25);
	await expect(draft).toBeVisible();
	await page.mouse.up();
	const maximum = editor.getByRole('slider', { name: 'Spectral selection maximum-frequency handle', exact: true });
	await expect(maximum).toBeVisible();
	const original = await maximum.getAttribute('aria-valuenow');
	const bounds = await maximum.boundingBox();
	expect(bounds).not.toBeNull();
	const first = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2, id: 1 };
	await page.mouse.move(first.x, first.y);
	await page.mouse.down();
	await page.mouse.move(first.x, first.y - 20, { steps: 3 });
	await expect(maximum).not.toHaveAttribute('aria-valuenow', original);
	const expected = await maximum.getAttribute('aria-valuenow');
	await page.keyboard.press('Escape');
	await page.mouse.up();
	await expect(maximum).toHaveAttribute('aria-valuenow', original);
	const middle = { ...first, y: first.y - 10 };
	const second = { ...middle, x: middle.x + 5, id: 2 };
	const final = { ...first, y: first.y - 20 };
	const native = await page.context().newCDPSession(page);
	await native.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [first] });
	await native.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [middle] });
	await expect(maximum).not.toHaveAttribute('aria-valuenow', original);
	await native.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [middle, second] });
	await native.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [final, second] });
	await native.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
	await expect(maximum).toHaveAttribute('aria-valuenow', expected);
});
