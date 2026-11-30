/* SPDX-License-Identifier: AGPL-3.0-only */

import { writeFile } from 'node:fs/promises';
import { createWavFixture, expect, test } from './audio-editor-test-fixtures.js';
import {
	bootEditor, chooseCommandAction, chooseDropdown, chooseNestedCommandAction, collectClientErrors, disableNativeSavePicker,
	importFiles, openExportDialog, readDownloadBytes, seekOnRuler,
} from './audio-editor-test-helpers.js';
import { installLiveOutputObserver } from './helpers/live-output-observer.js';
import { readWavePcm } from '../helpers/read-wave-pcm.ts';

test.use({ browserCoverage: false, bypassCSP: true });

test('Tracktion plays and exports a late selection from audio larger than its resident media budget', async ({ page }, testInfo) => {
	test.setTimeout(90_000);
	const sampleRate = 48_000;
	const fixture = createWavFixture({ name: 'large-source.wav', frequency: 440, duration: 365, sampleRate });
	fixture.buffer.fill(0, 44, 44 + sampleRate * 90 * 4);
	const path = testInfo.outputPath(fixture.name);
	await writeFile(path, fixture.buffer);
	await installLiveOutputObserver(page, '__largeTracktionAudio');
	await disableNativeSavePicker(page);
	const errors = collectClientErrors(page);
	const editor = await bootEditor(page, '/embed/en/');
	await importFiles(editor, [path], { timeout: 30_000 });
	await chooseNestedCommandAction(page, editor, 'View', ['Zoom', 'Fit project to width']);
	await seekOnRuler(page, editor, 400);
	const playhead = editor.getByRole('slider', { name: 'Playhead', exact: true });
	await expect.poll(async () => Number(await playhead.getAttribute('aria-valuenow'))).toBeGreaterThan(sampleRate * 90);
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect(editor.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
	await expect.poll(() => page.evaluate(() => globalThis.__largeTracktionAudio.some(block => block.peak > 0.1))).toBe(true);
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();
	await chooseCommandAction(page, editor, 'Select', 'Select all');
	for (const [name, frame] of [['Selection start', 120 * sampleRate], ['Selection end', 121 * sampleRate]]) {
		const control = editor.getByRole('group', { name, exact: true });
		await control.locator('.timecode__format-button').click();
		await page.getByRole('menuitem', { name: 'samples', exact: true }).click();
		const digits = String(frame).padStart(12, '0');
		await control.locator('.timecode-digit').first().click();
		await page.keyboard.type(digits);
		await page.keyboard.press('Enter');
		await expect(control.locator('.timecode-digit')).toHaveText([...digits]);
	}
	const dialog = await openExportDialog(page, editor);
	await chooseDropdown(page, dialog.locator('[data-export-field="output"]'), 'Current selection');
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	const link = dialog.locator('[data-export-download]');
	await expect(link).toBeVisible({ timeout: 30_000 });
	const wav = readWavePcm(await readDownloadBytes(page, link));
	expect(wav.sampleRate).toBe(sampleRate);
	expect(wav.channels[0]).toHaveLength(sampleRate);
	expect(wav.channels[0].some(sample => Math.abs(sample) > 0.1)).toBe(true);
	expect(errors).toEqual([]);
});
