/* SPDX-License-Identifier: AGPL-3.0-only */

import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { readWavePcm } from '../helpers/read-wave-pcm.ts';
import { folderMixFrames, tracktionFolderArchive } from '../helpers/tracktion-folder-project.ts';
import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseDropdown, disableNativeSavePicker, openExportDialog, readDownloadBytes, waitForProjectActivation } from './audio-editor-test-helpers.js';
import { exportSamples } from './helpers/round2-audio-export.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';

test.use({ browserCoverage: false, bypassCSP: true });

test('nested folder controls retain Tracktion pre-fader audio through mute and solo', async ({ page }) => {
	test.setTimeout(60_000);
	await installTracktionListeningCapture(page);
	const editor = await openFolders(page);
	const outer = editor.getByRole('treeitem', { name: 'Folder Dialogue, level 1', exact: true });
	const inner = editor.getByRole('treeitem', { name: 'Folder Room, level 2', exact: true });
	await expectNativeMix(page, editor, .28125, .25, 1);
	await folderToggle(outer, 'Mute folder', true);
	await expectNativeMix(page, editor, .125, .125, 2);
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0), { timeout: 12_000 })
		.toBeGreaterThan(24_000);
	const listening = await page.evaluate(() => [12_000, 24_000].map(frame => globalThis.__tracktionListening.streams[0][frame]));
	for (const sample of listening) expect(sample).toBeCloseTo(.125, 5);
	await editor.getByRole('button', { name: 'Play', exact: true }).waitFor();
	await folderToggle(inner, 'Solo folder', true);
	await expectNativeMix(page, editor, .0625, .0625, 3);
	await folderToggle(outer, 'Mute folder', false);
	await expectNativeMix(page, editor, .09375, .0625, 4);
});

for (const [mode, option] of [['stems', 'Individual stems (split by tracks)'], ['clips', 'Individual clips (split by clips)']]) test(`Tracktion renders individual ${mode} with the folder gates neutralized`, async ({ page }) => {
	const editor = await openFolders(page, { mute: true, solo: true });
	const dialog = await openExportDialog(page, editor);
	await chooseDropdown(page, dialog.getByRole('group', { name: 'Output', exact: true }), option);
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	const download = dialog.locator('[data-export-download]');
	await expect(download).toHaveAttribute('download', new RegExp(`-${mode}-.*\\.zip$`, 'u'), { timeout: 20_000 });
	const rendered = await page.evaluate(() => globalThis.tracktionRenderRanges);
	expect(rendered).toEqual(Array.from({ length: 3 }, () => ({ start: 0, end: folderMixFrames })));
	const archive = new ZipReader(new Uint8ArrayReader(await readDownloadBytes(page, download)), { useWebWorkers: false });
	try {
		const files = (await archive.getEntries()).filter(entry => entry.filename.endsWith('.wav'));
		expect(files).toHaveLength(3);
		for (const [name, level] of [['Voice', .125], ['Ambience', .09375], ['Music', .0625]]) {
			const file = files.find(entry => entry.filename.includes(name));
			expect(file).toBeTruthy();
			const { channels } = readWavePcm(await file.getData(new Uint8ArrayWriter()));
			for (const frame of [12_000, 24_000]) {
				expect(channels[0][frame]).toBeCloseTo(level, 5);
				expect(channels[1][frame]).toBeCloseTo(-level / 2, 5);
			}
		}
	} finally { await archive.close(); }
});

async function openFolders(page, options) {
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	const { project, blob } = await tracktionFolderArchive(options);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles({ name: 'Folders.sscape', mimeType: 'application/zip', buffer: Buffer.from(await blob.arrayBuffer()) });
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	return editor;
}

async function folderToggle(folder, name, enabled) {
	const button = folder.getByRole('button', { name, exact: true });
	await button.click();
	await expect(button).toHaveAttribute('aria-pressed', String(enabled));
}

async function expectNativeMix(page, editor, before, after, exports) {
	const samples = await exportSamples(page, editor);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual(Array.from({ length: exports }, () => ({ start: 0, end: folderMixFrames })));
	expect(samples[12_000]).toBeCloseTo(before, 5);
	expect(samples[24_000]).toBeCloseTo(after, 5);
}
