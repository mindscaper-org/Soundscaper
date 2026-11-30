/* SPDX-License-Identifier: AGPL-3.0-only */

import { open, writeFile } from 'node:fs/promises';
import { createWavFixture, expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseDropdown, collectClientErrors, disableNativeSavePicker, importFiles, openExportDialog } from './audio-editor-test-helpers.js';
import { measureProgrammeLoudness } from '../../src/common/editor/broadcast-loudness.ts';

test.use({ browserCoverage: false, bypassCSP: true });
test('Tracktion normalizes a whole mix above its buffered snapshot limit', async ({ page }, testInfo) => await verifyNormalizedMix(page, testInfo, true));
test('Tracktion normalizes a large whole mix without browser-private file storage', async ({ page }, testInfo) => await verifyNormalizedMix(page, testInfo, false));

async function verifyNormalizedMix(page, testInfo, useStorage) {
	test.setTimeout(110_000);
	const sampleRate = 48_000;
	const duration = 180;
	const { name, buffer } = createWavFixture({ name: 'normalizable-mix.wav', frequency: 440, duration, sampleRate });
	const path = testInfo.outputPath(name);
	await writeFile(path, buffer);
	await disableNativeSavePicker(page);
	await page.addInitScript(storage => {
		if (!storage) Object.defineProperty(navigator.storage, 'getDirectory', { configurable: true, value: undefined });
		const Original = globalThis.Worker;
		globalThis.tracktionNormalizedRenders = 0;
		globalThis.Worker = class extends Original {
			postMessage(message, ...options) {
				const kind = message.request?.kind;
				if (kind === 'renderPcmStream' || (storage && kind === 'renderPcmFile')) globalThis.tracktionNormalizedRenders++;
				return Reflect.apply(Original.prototype.postMessage, this, [message, ...options]);
			}
		};
	}, useStorage);
	const errors = collectClientErrors(page);
	const editor = await bootEditor(page, '/embed/en/');
	await importFiles(editor, [path], { timeout: 30_000 });
	const dialog = await openExportDialog(page, editor);
	await chooseDropdown(page, dialog.locator('[data-export-field="bitDepth"]'), '32-bit Float');
	await chooseDropdown(page, dialog.locator('[data-export-field="loudnessNormalization"]'), 'Streaming (-14 LUFS)');
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	const link = dialog.locator('[data-export-download]');
	await expect(link).toBeVisible({ timeout: 50_000 });
	const downloading = page.waitForEvent('download');
	await link.click();
	const result = await downloading;
	const file = await open(await result.path(), 'r');
	try {
		const header = Buffer.alloc(256);
		await file.read(header, 0, header.length, 0);
		const data = header.indexOf('data', 12, 'ascii');
		expect(header.toString('ascii', 0, 4)).toBe('RIFF');
		expect(data).toBeGreaterThan(0);
		expect(header.readUInt32LE(data + 4)).toBe(sampleRate * duration * 2 * 4);
		const window = Buffer.alloc(2 * sampleRate * 2 * 4);
		await file.read(window, 0, window.length, data + 8 + 10 * sampleRate * 2 * 4);
		const channels = [0, 1].map(channel => Float32Array.from({ length: 2 * sampleRate }, (_, frame) => window.readFloatLE((frame * 2 + channel) * 4)));
		const measured = measureProgrammeLoudness(channels, sampleRate).integratedLufs;
		expect(measured).toBeCloseTo(-14, 1);
	} finally { await file.close(); }
	expect(await page.evaluate(() => globalThis.tracktionNormalizedRenders)).toBe(1);
	expect(errors).toEqual([]);
}
