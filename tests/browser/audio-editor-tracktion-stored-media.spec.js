/* SPDX-License-Identifier: AGPL-3.0-only */

import { open, writeFile } from 'node:fs/promises';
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

test('Tracktion delivers a whole mix above its buffered snapshot limit', async ({ page }, testInfo) => {
	test.setTimeout(120_000);
	const sampleRate = 48_000;
	const duration = 180;
	const path = testInfo.outputPath('long-mix.wav');
	await writeFile(path, createWavFixture({ name: 'long-mix.wav', frequency: 440, duration, sampleRate }).buffer);
	await disableNativeSavePicker(page);
	await page.addInitScript(() => {
		const Original = globalThis.Worker;
		const proof = globalThis.tracktionFileRender = { runs: 0, progress: [] };
		const observer = new MutationObserver(() => {
			const output = document.querySelector('[data-export-progress] output');
			if (output && proof.pending) proof.progress.push(Number.parseInt(output.textContent, 10));
		});
		observer.observe(document, { subtree: true, childList: true, characterData: true });
		globalThis.Worker = class extends Original {
			postMessage(message, ...options) {
				if (message.request?.kind === 'renderPcmFile') {
					proof.runs++;
					proof.pending = true;
					const finish = ({ data }) => {
						if (data.id !== message.id || 'renderProgress' in data) return;
						proof.pending = false;
						this.removeEventListener('message', finish);
					};
					this.addEventListener('message', finish);
				}
				return Reflect.apply(Original.prototype.postMessage, this, [message, ...options]);
			}
		};
	});
	const errors = collectClientErrors(page);
	const editor = await bootEditor(page, '/embed/en/');
	await importFiles(editor, [path], { timeout: 30_000 });
	const dialog = await openExportDialog(page, editor);
	await chooseDropdown(page, dialog.locator('[data-export-field="bitDepth"]'), '32-bit Float');
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	const link = dialog.locator('[data-export-download]');
	await expect(link).toBeVisible({ timeout: 90_000 });
	const downloading = page.waitForEvent('download');
	await link.click();
	const result = await downloading;
	const file = await open(await result.path(), 'r');
	try {
		const { size } = await file.stat();
		const header = Buffer.alloc(256);
		await file.read(header, 0, header.length, 0);
		const data = header.indexOf('data', 12, 'ascii');
		expect(header.toString('ascii', 0, 4)).toBe('RIFF');
		expect(header.toString('ascii', 8, 12)).toBe('WAVE');
		expect(data).toBeGreaterThan(0);
		expect(header.readUInt32LE(data + 4)).toBe(sampleRate * duration * 2 * 4);
		expect(size).toBeGreaterThan(64 * 1024 ** 2);
		const tail = Buffer.alloc(512);
		await file.read(tail, 0, tail.length, size - tail.length);
		const samples = Array.from({ length: tail.length / 4 }, (_, frame) => tail.readFloatLE(frame * 4));
		expect(samples.some(sample => Number.isFinite(sample) && Math.abs(sample) > 0.1)).toBe(true);
	} finally { await file.close(); }
	const { runs, progress } = await page.evaluate(() => globalThis.tracktionFileRender);
	expect(runs).toBe(1);
	expect(progress.some(value => value > 0 && value < 70)).toBe(true);
	expect(progress.every((value, index) => index === 0 || value >= progress[index - 1])).toBe(true);
	expect(errors).toEqual([]);
});
