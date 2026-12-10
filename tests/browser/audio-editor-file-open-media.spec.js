/* SPDX-License-Identifier: AGPL-3.0-only */

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createWavFixture, expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseFileAction, clipByName, closeDialog, importFiles } from './audio-editor-test-helpers.js';

test('local audio browser previews and drops a file from a favorite folder', async ({ page }, testInfo) => {
	await page.addInitScript(() => { Object.defineProperty(window, 'showDirectoryPicker', { value: undefined }); });
	const directory = testInfo.outputPath('Samples');
	const takes = join(directory, 'Takes');
	await mkdir(takes, { recursive: true });
	const tone = createWavFixture({ name: 'folder-tone.wav', frequency: 660 });
	await writeFile(join(takes, tone.name), tone.buffer);
	await writeFile(join(takes, 'notes.txt'), 'Ignore this document');
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	const starting = createWavFixture({ name: 'already-in-project.wav', frequency: 330 });
	await importFiles(editor, [starting]);
	await chooseFileAction(page, editor, 'Browse local audio');
	const dialog = page.getByRole('dialog', { name: 'Browse local audio', exact: true });
	const choose = async (control) => {
		const picker = page.waitForEvent('filechooser');
		await control.click();
		await (await picker).setFiles(directory);
	};
	await choose(dialog.getByRole('button', { name: 'Choose folder', exact: true }));
	await dialog.getByRole('button', { name: 'Takes', exact: true }).click();
	await expect(dialog.getByRole('button', { name: 'notes.txt', exact: true })).toHaveCount(0);
	await dialog.getByRole('button', { name: 'Add folder to favorites', exact: true }).click();
	await expect(dialog.getByRole('button', { name: 'Remove folder from favorites', exact: true })).toBeVisible();
	await closeDialog(dialog);
	await chooseFileAction(page, editor, 'Browse local audio');
	await choose(dialog.getByRole('button', { name: 'Samples / Takes', exact: true }));
	const file = dialog.getByRole('button', { name: tone.name, exact: true });
	await file.click();
	const preview = dialog.locator('audio[aria-label="Preview folder-tone.wav"]');
	await expect.poll(() => preview.evaluate(audio => audio.duration)).toBeCloseTo(0.8, 2);
	await preview.evaluate(async audio => { await audio.play(); });
	await expect.poll(() => preview.evaluate(audio => audio.currentTime)).toBeGreaterThan(0);
	const lane = clipByName(editor, starting.name).locator('xpath=ancestor::*[@data-track-row][1]').locator('[data-track-lane]');
	await file.dragTo(lane, { targetPosition: { x: 360, y: 30 } });
	const imported = clipByName(lane, tone.name);
	await expect(imported).toBeVisible({ timeout: 20_000 });
	await dialog.getByRole('button', { name: 'Remove Samples / Takes from favorites', exact: true }).click();
	await expect(dialog.getByRole('button', { name: 'Samples / Takes', exact: true })).toHaveCount(0);
});

test('local audio browser reopens a stored directory handle and adds its file through the keyboard path', async ({ page, browserName }) => {
	test.skip(browserName !== 'chromium', 'This case uses Chromium directory handles. Folder input is covered separately.');
	const tone = createWavFixture({ name: 'remembered.wav', frequency: 440, duration: 0.1 });
	await page.addInitScript((bytes) => {
		Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: async () => {
			const root = await navigator.storage.getDirectory();
			const directory = await root.getDirectoryHandle('Stored sounds', { create: true });
			const handle = await directory.getFileHandle('remembered.wav', { create: true });
			const output = await handle.createWritable();
			await output.write(Uint8Array.from(bytes));
			await output.close();
			return directory;
		} });
	}, [...tone.buffer]);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await chooseFileAction(page, editor, 'Browse local audio');
	const dialog = page.getByRole('dialog', { name: 'Browse local audio', exact: true });
	await dialog.getByRole('button', { name: 'Choose folder', exact: true }).click();
	await dialog.getByRole('button', { name: 'Add folder to favorites', exact: true }).click();
	await expect(dialog.getByRole('button', { name: 'Remove folder from favorites', exact: true })).toBeVisible();
	await closeDialog(dialog);
	await chooseFileAction(page, editor, 'Browse local audio');
	await dialog.getByRole('button', { name: 'Stored sounds', exact: true }).click();
	await dialog.getByRole('button', { name: tone.name, exact: true }).press('Enter');
	await dialog.getByRole('button', { name: 'Add to timeline', exact: true }).press('Enter');
	await expect(clipByName(editor, tone.name)).toBeVisible({ timeout: 20_000 });
});

test('mobile File Open starts a new project for audio while File Import keeps the active project', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	const originalId = await editor.getAttribute('data-project-id');
	const first = createWavFixture({ name: 'phone-recording.wav', frequency: 330 });

	const opening = page.waitForEvent('filechooser');
	await chooseFileAction(page, editor, 'Open');
	const chooser = await opening;
	const accepted = (await (await chooser.element()).getAttribute('accept'))?.split(',');
	expect(accepted).toEqual(expect.arrayContaining(['.aup4', 'audio/*', '.wav', '.mp4', '.cue', '.srt']));
	await chooser.setFiles(first);
	await expect.poll(() => editor.getAttribute('data-project-id')).not.toBe(originalId);
	const openedId = await editor.getAttribute('data-project-id');
	await expect(editor).toHaveAttribute('data-clip-count', '1', { timeout: 20_000 });

	const importing = page.waitForEvent('filechooser');
	await chooseFileAction(page, editor, 'Import');
	await (await importing).setFiles(createWavFixture({ name: 'second-take.wav', frequency: 660 }));
	await expect(editor).toHaveAttribute('data-clip-count', '2', { timeout: 20_000 });
	await expect(editor).toHaveAttribute('data-project-id', openedId);

	await page.setViewportSize({ width: 1280, height: 800 });
	const tabs = editor.getByRole('navigation', { name: 'Project tabs' }).getByRole('tab');
	await expect(tabs).toHaveCount(2);
	await expect(tabs.last()).toContainText('phone-recording');
	await tabs.first().click();
	await expect(editor).toHaveAttribute('data-project-id', originalId);
	await expect(editor).toHaveAttribute('data-clip-count', '0');
	await tabs.last().click();
	await expect(editor).toHaveAttribute('data-project-id', openedId);
	await expect(editor).toHaveAttribute('data-clip-count', '2');
});

test('mobile File Open creates a CUE project only after its import destination is accepted', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	const originalId = await editor.getAttribute('data-project-id');
	const choosingFile = page.waitForEvent('filechooser');
	await chooseFileAction(page, editor, 'Open');
	const cue = {
		name: 'album.cue',
		mimeType: 'application/x-cue',
		buffer: Buffer.from('TITLE "Album"\nTRACK 01 AUDIO\n TITLE "Intro"\n INDEX 01 00:00:00\nTRACK 02 AUDIO\n TITLE "Song"\n INDEX 01 00:01:00'),
	};
	await (await choosingFile).setFiles(cue);
	const dialog = page.getByRole('dialog', { name: 'Import', exact: true });
	await expect(dialog).toContainText('album.cue');
	await expect(editor).toHaveAttribute('data-project-id', originalId);
	await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(dialog).toBeHidden();
	await expect(editor).toHaveAttribute('data-project-id', originalId);
	await expect(editor.locator('[data-label-track] [data-label-id]')).toHaveCount(0);

	const choosingAgain = page.waitForEvent('filechooser');
	await chooseFileAction(page, editor, 'Open');
	await (await choosingAgain).setFiles(cue);
	await expect(dialog).toContainText('album.cue');
	await expect(editor).toHaveAttribute('data-project-id', originalId);
	await dialog.getByRole('button', { name: 'Labels', exact: true }).click();
	await expect(dialog).toBeHidden();
	await expect.poll(() => editor.getAttribute('data-project-id')).not.toBe(originalId);
	const openedId = await editor.getAttribute('data-project-id');
	await expect(editor.locator('[data-label-track] [data-label-id]')).toHaveCount(2);
	await expect(editor).toHaveAttribute('data-project-id', openedId);
	await page.setViewportSize({ width: 1280, height: 800 });
	const tabs = editor.getByRole('navigation', { name: 'Project tabs' }).getByRole('tab');
	await expect(tabs).toHaveCount(2);
	await tabs.first().click();
	await expect(editor).toHaveAttribute('data-project-id', originalId);
	await expect(editor.locator('[data-label-track] [data-label-id]')).toHaveCount(0);
});
