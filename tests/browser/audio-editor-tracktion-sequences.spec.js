/* SPDX-License-Identifier: AGPL-3.0-only */

import { readWavePcm } from '../helpers/read-wave-pcm.ts';
import { tracktionSequenceArchive } from '../helpers/tracktion-sequence-project.ts';
import { expect, test } from './audio-editor-test-fixtures.js';
import {
	bootEditor, chooseDropdown, chooseFileAction, closeDialog, disableNativeSavePicker,
	openExportDialog, readDownloadBytes, waitForProjectActivation,
} from './audio-editor-test-helpers.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';

test.use({ browserCoverage: false, bypassCSP: true });

test('Tracktion plays both timelines and exports the owning sequence from the regular editor', async ({ page }) => {
	test.setTimeout(80_000);
	await installTracktionListeningCapture(page);
	await observeTracktionRenders(page);
	await disableNativeSavePicker(page);
	const { project, blob } = await tracktionSequenceArchive();
	const editor = await bootEditor(page, '/embed/en/');
	const picking = page.waitForEvent('filechooser');
	await chooseFileAction(page, editor, 'Open');
	await (await picking).setFiles({ name: 'Two timelines.sscape', mimeType: 'application/zip', buffer: Buffer.from(await blob.arrayBuffer()) });
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	await expect(editor.getByRole('treeitem', { name: 'Folder Alternate take, level 1', exact: true })).toBeVisible();
	await expect(editor.getByRole('treeitem', { name: 'Folder Primary take, level 1', exact: true })).toBeVisible();
	const play = editor.getByRole('button', { name: 'Play', exact: true });
	await play.click();
	await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0), { timeout: 12_000 })
		.toBeGreaterThan(32_000);
	const audible = await page.evaluate(() => [12_000, 32_000].map(frame => globalThis.__tracktionListening.streams[0][frame]));
	expect(audible[0]).toBeCloseTo(.375, 5);
	expect(audible[1]).toBeCloseTo(.25, 5);
	await play.waitFor();

	const primary = await exportWav(page, editor);
	assertAudio(primary, 30_000, .125);
	const alternate = await exportWav(page, editor, 'Alternate order');
	assertAudio(alternate, 24_000, .25);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: 30_000 }, { start: 0, end: 30_000 }]);
});

async function exportWav(page, editor, order) {
	const dialog = await openExportDialog(page, editor);
	if (order) await chooseDropdown(page, dialog.getByRole('group', { name: 'Output', exact: true }), order);
	await chooseDropdown(page, dialog.getByRole('group', { name: 'Format', exact: true }), 'WAV');
	const link = dialog.locator('[data-export-download]');
	const previousDownload = await link.getAttribute('href');
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	await expect.poll(async () => {
		if (!await link.isVisible()) return false;
		const href = await link.getAttribute('href');
		return Boolean(href && href !== '#' && href !== previousDownload);
	}, { timeout: 20_000 }).toBe(true);
	const audio = readWavePcm(await readDownloadBytes(page, link));
	await closeDialog(dialog);
	return audio;
}

function assertAudio({ sampleRate, channels }, length, amplitude) {
	expect(sampleRate).toBe(48_000);
	expect(channels.map(channel => channel.length)).toEqual([length, length]);
	for (const frame of [10_000, 20_000]) {
		expect(channels[0][frame]).toBeCloseTo(amplitude, 5);
		expect(channels[1][frame]).toBeCloseTo(-amplitude / 2, 5);
	}
}
