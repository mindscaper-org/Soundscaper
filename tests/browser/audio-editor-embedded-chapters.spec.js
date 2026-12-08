/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test, createWavFixture } from './audio-editor-test-fixtures.js';
import {
	bootEditor, chooseCommandAction, chooseDropdown, chooseFileAction, chooseNestedCommandAction, closeDialog, collectClientErrors,
	disableNativeSavePicker, importFiles, openExportDialog, readDownloadBytes,
	registerAudioEditorHooks, waitForProjectActivation,
} from './audio-editor-test-helpers.js';
import { chooseExportFormat } from './helpers/export-format-selection.js';

async function projectWithChapter(page, existingEditor = null) {
	const editor = existingEditor ?? await bootEditor(page, '/embed/en/');
	await importFiles(editor, [createWavFixture({ name: 'chapter-source.wav', frequency: 330, duration: 0.5 })]);
	await addChapterLabel(page, editor, 'Opening chapter');
	return editor;
}

async function addChapterLabel(page, editor, name) {
	await chooseCommandAction(page, editor, 'Edit', 'Add label');
	const title = editor.getByRole('textbox', { name: /^Edit labels:/ });
	await title.fill(name);
	await title.press('Enter');
	await expect(editor.getByRole('group', { name: `Edit labels: ${name}`, exact: true })).toBeVisible();
}

test.describe('embedded audio chapters', () => {
	registerAudioEditorHooks();

	test('chapter picker identifies the source outside the selection and offers an in-range track', async ({ page }) => {
		await disableNativeSavePicker(page);
		const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
		await importFiles(editor, [createWavFixture({ name: 'Take.wav', frequency: 330, duration: 1 })]);
		await importFiles(editor, [{
			name: 'Edited chapters.txt', mimeType: 'text/plain', buffer: Buffer.from('0.2\t0.4\tValid chapter\n'),
		}]);
		const choosing = page.waitForEvent('filechooser');
		await chooseFileAction(page, editor, 'Import');
		await (await choosing).setFiles({
			name: 'Later.cue', mimeType: 'application/x-cue',
			buffer: Buffer.from('TRACK 01 AUDIO\n TITLE "Later"\n INDEX 01 00:00:60'),
		});
		await page.getByRole('dialog', { name: 'Import', exact: true }).getByRole('button', { name: 'Markers', exact: true }).click();
		await expect(editor.locator('[data-status]')).toHaveText('Markers: 1');
		await chooseCommandAction(page, editor, 'Select', 'Select all');
		const end = editor.getByRole('group', { name: 'Selection end', exact: true });
		await end.locator('.timecode__display').dblclick();
		await end.locator('input').fill('0.5');
		await end.locator('input').press('Enter');
		const dialog = await openExportDialog(page, editor);
		await chooseDropdown(page, dialog.locator('[data-export-field="output"]'), 'Current selection');
		const track = dialog.getByRole('group', { name: 'Chapter track', exact: true });
		await expect(track.getByRole('button')).toHaveAccessibleName('Chapter track: Markers (outside export range)');
		await expect(dialog.locator('[data-export-chapters-hint]'))
			.toHaveText('Choose a chapter track with markers or labels in the export range.');
		const chapters = dialog.getByRole('checkbox', { name: 'Embed chapters', exact: true });
		await expect(chapters).toBeDisabled();
		await chooseDropdown(page, track, 'Edited chapters');
		await chapters.check();
		await dialog.getByRole('button', { name: 'Export', exact: true }).click();
		const download = dialog.locator('[data-export-download]');
		await expect(download).toBeVisible();
		const bytes = Buffer.from(await readDownloadBytes(page, download));
		expect(bytes.includes(Buffer.from('cue '))).toBe(true);
		expect(bytes.includes(Buffer.from('Valid chapter'))).toBe(true);
	});

	test('chapter controls retain label-free feedback and opt-in native MP3 delivery', async ({ page }) => {
		const caseTimeout = test.info().timeout;
		test.setTimeout(caseTimeout * 2 + 60_000);
		await disableNativeSavePicker(page);
		const errors = collectClientErrors(page);
		const editor = await bootEditor(page, '/embed/en/');
		await test.step('without labels', async () => {
			await importFiles(editor, [createWavFixture({ name: 'without-labels.wav', frequency: 330, duration: 0.25 })]);
			const dialog = await openExportDialog(page, editor);
			await chooseDropdown(page, dialog.locator('[data-export-field="format"]'), 'MP3');
			await expect(dialog.getByRole('checkbox', { name: 'Embed chapters', exact: true })).toBeDisabled();
			await expect(dialog.getByText('Add markers or labels in the export range to embed chapters.', { exact: true })).toBeVisible();
			await dialog.getByRole('button', { name: 'Close', exact: true }).first().click();
			await expect(dialog).toBeHidden();
		}, { timeout: caseTimeout });
		await test.step('chapter format and output controls', async () => {
			const previousId = await editor.getAttribute('data-project-id');
			await editor.getByRole('button', { name: 'New project', exact: true }).click();
			await expect(editor).not.toHaveAttribute('data-project-id', previousId);
			await waitForProjectActivation(editor);
			await expect(editor).toHaveAttribute('data-clip-count', '0');
			await expect(editor.locator('[data-label-id]')).toHaveCount(0);
			await projectWithChapter(page, editor);
			const dialog = await openExportDialog(page, editor);
			const chapters = dialog.getByRole('checkbox', { name: 'Embed chapters', exact: true });
			await expect(chapters).not.toBeChecked();
			await chooseDropdown(page, dialog.locator('[data-export-field="format"]'), 'MP3');
			await expect(chapters).not.toBeChecked();
			await chapters.check();
			await chooseDropdown(page, dialog.getByRole('group', { name: 'Format', exact: true }), 'AAC');
			await expect(chapters).toBeChecked();
			await chooseDropdown(page, dialog.locator('[data-export-field="output"]'), 'Individual stems (split by tracks)');
			await expect(chapters).toHaveCount(0);
			await chooseDropdown(page, dialog.locator('[data-export-field="output"]'), 'Entire project');
			await expect(chapters).toBeChecked();
			await chooseExportFormat(page, dialog, 'WAV');
			await expect(chapters).toBeChecked();
			await dialog.getByRole('button', { name: 'Close', exact: true }).first().click();
			await expect(dialog).toBeHidden();
		}, { timeout: caseTimeout });
		await test.step('native MP3 chapter delivery', async () => {
			const dialog = await openExportDialog(page, editor);
			await chooseDropdown(page, dialog.locator('[data-export-field="format"]'), 'MP3');
			// Reset the opt-in before checking the delivery path.
			await dialog.getByRole('checkbox', { name: 'Embed chapters', exact: true }).uncheck();
			await expect(dialog.getByRole('checkbox', { name: 'Embed chapters', exact: true })).not.toBeChecked();
			await dialog.getByRole('checkbox', { name: 'Embed chapters', exact: true }).check();
			await dialog.getByRole('button', { name: 'Export', exact: true }).click();
			const download = dialog.locator('[data-export-download]');
			await expect(download).toBeVisible({ timeout: 30_000 });
			await expect(download).toHaveAttribute('download', /\.mp3$/u);
			const bytes = Buffer.from(await readDownloadBytes(page, download));
			expect(bytes.subarray(0, 3).toString('ascii')).toBe('ID3');
			for (const text of ['CHAP', 'CTOC', 'Opening chapter']) expect(bytes.includes(Buffer.from(text))).toBe(true);
			expect(errors).toEqual([]);
		}, { timeout: 60_000 });
	});

	test('opting in downloads an M4A with label chapter metadata through native AAC', async ({ page }) => {
		test.setTimeout(60_000);
		await disableNativeSavePicker(page);
		const errors = collectClientErrors(page);
		const editor = await projectWithChapter(page);
		const supported = await page.evaluate(async () => {
			if (typeof AudioEncoder !== 'function' || typeof AudioEncoder.isConfigSupported !== 'function') return false;
			try {
				return (await AudioEncoder.isConfigSupported({
					codec: 'mp4a.40.2', sampleRate: 48_000, numberOfChannels: 2,
					bitrate: 192_000, aac: { format: 'aac' },
				})).supported === true;
			} catch { return false; }
		});
		test.skip(!supported, 'The browser does not support the exact AAC-LC export tuple.');
		const dialog = await openExportDialog(page, editor);
		await chooseDropdown(page, dialog.getByRole('group', { name: 'Format', exact: true }), 'AAC');
		await dialog.getByRole('checkbox', { name: 'Embed chapters', exact: true }).check();
		await dialog.getByRole('button', { name: 'Export', exact: true }).click();
		const download = dialog.locator('[data-export-download]');
		await expect(download).toBeVisible({ timeout: 30_000 });
		await expect(download).toHaveAttribute('download', /\.m4a$/u);
		const bytes = Buffer.from(await readDownloadBytes(page, download));
		expect(bytes.subarray(4, 8).toString('ascii')).toBe('ftyp');
		for (const text of ['chpl', 'Opening chapter']) expect(bytes.includes(Buffer.from(text))).toBe(true);
		expect(errors).toEqual([]);
	});

	test('chapter track switches the source written into MP3 and WAV', async ({ page }) => {
		test.setTimeout(70_000);
		await disableNativeSavePicker(page);
		const editor = await projectWithChapter(page);
		await chooseNestedCommandAction(page, editor, 'Tracks', ['Add new track', 'New label track']);
		await addChapterLabel(page, editor, 'Alternate chapter');
		await chooseNestedCommandAction(page, editor, 'Window', ['Markers']);
		const markers = editor.getByRole('region', { name: 'Markers', exact: true });
		await markers.getByRole('button', { name: '+ New Marker', exact: true }).click();
		await markers.getByRole('button', { name: /^Unnamed annotation.*Marker/u }).press('Enter');
		const name = markers.getByRole('textbox', { name: 'Name', exact: true });
		await name.fill('Timeline chapter');
		await name.press('Enter');

		let dialog = await openExportDialog(page, editor);
		await chooseDropdown(page, dialog.getByRole('group', { name: 'Format', exact: true }), 'MP3');
		const chapterTrack = () => dialog.getByRole('group', { name: 'Chapter track', exact: true });
		await expect(chapterTrack().getByRole('button')).toHaveAccessibleName('Chapter track: All label tracks');
		await chooseDropdown(page, chapterTrack(), 'Markers');
		await dialog.getByRole('checkbox', { name: 'Embed chapters', exact: true }).check();
		await dialog.getByRole('button', { name: 'Export', exact: true }).click();
		let download = dialog.locator('[data-export-download]');
		await expect(download).toBeVisible({ timeout: 30_000 });
		const mp3 = Buffer.from(await readDownloadBytes(page, download));
		expect(mp3.includes(Buffer.from('CHAP'))).toBe(true);
		expect(mp3.includes(Buffer.from('Timeline chapter'))).toBe(true);
		expect(mp3.includes(Buffer.from('Opening chapter'))).toBe(false);
		await closeDialog(dialog);

		dialog = await openExportDialog(page, editor);
		await chooseExportFormat(page, dialog, 'WAV');
		await chooseDropdown(page, chapterTrack(), 'All label tracks');
		await dialog.getByRole('checkbox', { name: 'Embed chapters', exact: true }).check();
		await dialog.getByRole('button', { name: 'Export', exact: true }).click();
		download = dialog.locator('[data-export-download]');
		await expect(download).toBeVisible({ timeout: 30_000 });
		const wav = Buffer.from(await readDownloadBytes(page, download));
		for (const text of ['cue ', 'Opening chapter', 'Alternate chapter']) expect(wav.includes(Buffer.from(text))).toBe(true);
		expect(wav.includes(Buffer.from('Timeline chapter'))).toBe(false);
	});
});
