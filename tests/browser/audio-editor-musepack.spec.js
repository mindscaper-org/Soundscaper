/* SPDX-License-Identifier: AGPL-3.0-only */

import { readFile } from 'node:fs/promises';
import { strFromU8, unzipSync } from 'fflate';
import { expect, test } from './audio-editor-test-fixtures.js';
import {
	bootEditor, chooseDropdown, chooseExportProjectFileAction, chooseFileAction, commitInput,
	disableNativeSavePicker, downloadBytes, openExportDialog, readDownloadBytes,
} from './audio-editor-test-helpers.js';

test('imports Musepack from File and exports a reimportable Musepack SV8 file', async ({ page }) => {
	await disableNativeSavePicker(page);
	const editor = await bootEditor(page, '/embed/en/');
	const input = await readFile(new URL('../fixtures/musepack/tone-sv7.mpc', import.meta.url));
	const chooseImport = async (name, buffer) => {
		const choosing = page.waitForEvent('filechooser');
		await chooseFileAction(page, editor, 'Import');
		await (await choosing).setFiles({ name, mimeType: 'audio/x-musepack', buffer });
	};
	await chooseImport('Original.mpc', input);
	await expect(editor).toHaveAttribute('data-clip-count', '1');
	const dialog = await openExportDialog(page, editor);
	await chooseDropdown(page, dialog.getByRole('group', { name: 'Format', exact: true }), 'Musepack (MPC)');
	await commitInput(dialog.getByRole('spinbutton', { name: 'Sample rate', exact: true }), '44100');
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	const link = dialog.getByRole('link', { name: /\.mpc$/u });
	await expect(link).toBeVisible({ timeout: 20_000 });
	await expect(link).toHaveAttribute('download', /\.mpc$/u);
	const output = Buffer.from(await readDownloadBytes(page, link));
	expect(output.subarray(0, 4).toString('ascii')).toBe('MPCK');
	await dialog.getByRole('button', { name: 'Close', exact: true }).click();
	await chooseImport('Round trip.mpc', output);
	await expect(editor).toHaveAttribute('data-clip-count', '2');
	const saving = page.waitForEvent('download');
	await chooseExportProjectFileAction(page, editor);
	const download = await saving;
	try {
		const entries = unzipSync(await downloadBytes(download));
		const { sources } = JSON.parse(strFromU8(entries['project.json']));
		expect(sources).toEqual(expect.arrayContaining(['Original.mpc', 'Round trip.mpc'].map(name =>
			expect.objectContaining({ name, sampleRate: 44_100, frameCount: 4410, channelCount: 2 }))));
	} finally { await download.delete(); }
});
