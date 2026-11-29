/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test, toneA } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseFileAction, clipByName, collectClientErrors, disableNativeSavePicker, importFiles, waitForEditor, waitForProjectActivation } from './audio-editor-test-helpers.js';
import { readWavePcm } from '../helpers/read-wave-pcm.ts';
import { exportSamples } from './helpers/round2-audio-export.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';

test.use({ bypassCSP: true });

async function openSnapshots(page, editor) {
	await chooseFileAction(page, editor, 'Session snapshots');
	const dialog = page.getByRole('dialog', { name: 'Session snapshots', exact: true });
	await expect(dialog).toBeVisible();
	return dialog;
}

test('named snapshots restore deleted audio, support undo and persist across reloads', async ({ page }) => {
	await installTracktionListeningCapture(page);
	await observeTracktionRenders(page);
	await disableNativeSavePicker(page);
	const errors = collectClientErrors(page);
	let editor = await bootEditor(page, '/embed/en/');
	await expect(page.getByRole('dialog', { name: 'Session snapshots', exact: true })).toHaveCount(0);
	await importFiles(editor, [toneA]);
	let dialog = await openSnapshots(page, editor);
	await expect(dialog.getByText('No snapshots yet.', { exact: true })).toBeVisible();
	await dialog.getByRole('textbox', { name: 'Snapshot name', exact: true }).fill('Before deletion');
	await dialog.getByRole('button', { name: 'Create snapshot', exact: true }).click();
	await expect(dialog.getByRole('option', { name: 'Before deletion', exact: true })).toHaveCount(1);
	await dialog.getByRole('button', { name: 'Done', exact: true }).click();
	await clipByName(editor, toneA.name).click();
	await page.keyboard.press('Delete');
	await expect(clipByName(editor, toneA.name)).toHaveCount(0);
	dialog = await openSnapshots(page, editor);
	await dialog.getByRole('listbox', { name: 'Saved snapshots', exact: true }).selectOption({ label: 'Before deletion' });
	await dialog.getByRole('button', { name: 'Restore snapshot', exact: true }).click();
	await expect(clipByName(editor, toneA.name)).toHaveCount(1);
	await dialog.getByRole('button', { name: 'Done', exact: true }).click();
	const play = editor.getByRole('button', { name: 'Play', exact: true });
	await play.click();
	const frames = [6019, 9171];
	await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0), { timeout: 12_000 })
		.toBeGreaterThan(frames[1]);
	const played = await page.evaluate(frames => frames.map(frame => globalThis.__tracktionListening.streams[0][frame]), frames);
	await play.waitFor();
	const exported = await exportSamples(page, editor);
	const { channels: [source] } = readWavePcm(toneA.buffer);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: source.length }]);
	expect(exported).toHaveLength(source.length);
	frames.forEach((frame, index) => {
		expect(played[index]).toBeCloseTo(source[frame], 5);
		expect(exported[frame]).toBeCloseTo(source[frame], 5);
	});
	await page.keyboard.press('ControlOrMeta+z');
	await expect(clipByName(editor, toneA.name)).toHaveCount(0);
	await page.keyboard.press('ControlOrMeta+Shift+z');
	await expect(clipByName(editor, toneA.name)).toHaveCount(1);
	dialog = await openSnapshots(page, editor);
	await dialog.getByRole('listbox', { name: 'Saved snapshots', exact: true }).selectOption({ label: 'Before deletion' });
	await dialog.getByRole('textbox', { name: 'Snapshot name', exact: true }).fill('Original arrangement');
	await dialog.getByRole('button', { name: 'Rename snapshot', exact: true }).click();
	await expect(dialog.getByRole('option', { name: 'Original arrangement', exact: true })).toHaveCount(1);
	await dialog.getByRole('button', { name: 'Done', exact: true }).click();
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	await page.reload();
	editor = await waitForEditor(page);
	await waitForProjectActivation(editor);
	dialog = await openSnapshots(page, editor);
	await dialog.getByRole('listbox', { name: 'Saved snapshots', exact: true }).selectOption({ label: 'Original arrangement' });
	await dialog.getByRole('button', { name: 'Delete snapshot', exact: true }).click();
	await expect(dialog.getByText('No snapshots yet.', { exact: true })).toBeVisible();
	await dialog.getByRole('button', { name: 'Done', exact: true }).click();
	await expect(clipByName(editor, toneA.name)).toHaveCount(1);
	expect(errors).toEqual([]);
});
