/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, longTone, test } from './audio-editor-test-fixtures.js';
import {
	bootEditor, chooseDropdown, clipByName, disableNativeSavePicker, importFiles,
	openExportDialog, readDownloadBytes,
} from './audio-editor-test-helpers.js';
import { createDeterministicSilentVideoFixture } from './fixtures/deterministic-av-media.js';
import { selectClipRange } from './helpers/clip-range-selection.ts';

test('exports the canvas background and audio when the selection follows the last picture', async ({ page }) => {
	await disableNativeSavePicker(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await importFiles(editor, [createDeterministicSilentVideoFixture('Opening picture.webm'), longTone]);
	await expect(editor.getByRole('group', { name: 'Video clip: Opening picture', exact: true })).toBeVisible();
	await selectClipRange(page, editor, clipByName(editor, longTone.name), .35, .50);
	const dialog = await openExportDialog(page, editor);
	await chooseDropdown(page, dialog.locator('[data-export-field="format"]'), 'WebM video');
	await chooseDropdown(page, dialog.locator('[data-export-field="output"]'), 'Current selection');
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	const download = dialog.locator('[data-export-download]');
	const error = page.getByRole('region', { name: 'Unknown error', exact: true });
	await expect(download.or(error).first()).toBeVisible({ timeout: 20_000 });
	expect(await error.allTextContents()).toEqual([]);
	await expect(download).toHaveAttribute('download', /\.webm$/u);
	const bytes = await readDownloadBytes(page, download);
	const { pixel, duration, peak } = await page.evaluate(async data => {
		const buffer = Uint8Array.from(data).buffer;
		const context = new OfflineAudioContext(1, 1, 48_000);
		const audio = await context.decodeAudioData(buffer.slice(0));
		const video = document.createElement('video');
		video.muted = true;
		video.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0';
		document.body.append(video);
		const url = URL.createObjectURL(new Blob([buffer], { type: 'video/webm' }));
		const waitForVideo = (event: 'loadeddata' | 'seeked'): Promise<void> => new Promise((resolve, reject) => {
			video.addEventListener(event, () => resolve(), { once: true });
			video.onerror = () => reject(new Error('The exported video did not decode.'));
		});
		try {
			const loaded = waitForVideo('loadeddata');
			video.src = url;
			await loaded;
			const seeked = waitForVideo('seeked');
			video.currentTime = .5;
			await seeked;
			const canvas = document.createElement('canvas');
			canvas.width = 1;
			canvas.height = 1;
			const pixels = canvas.getContext('2d')!;
			pixels.drawImage(video, 0, 0, 1, 1);
			return {
				pixel: [...pixels.getImageData(0, 0, 1, 1).data],
				duration: video.duration,
				peak: audio.getChannelData(0).reduce((max, value) => Math.max(max, Math.abs(value)), 0),
			};
		} finally {
			video.removeAttribute('src');
			video.load();
			video.remove();
			URL.revokeObjectURL(url);
		}
	}, Array.from(bytes));
	expect(pixel).toEqual([0, 0, 0, 255]);
	expect(duration).toBeGreaterThan(1.1);
	expect(duration).toBeLessThan(1.35);
	expect(peak).toBeGreaterThan(.1);
});
