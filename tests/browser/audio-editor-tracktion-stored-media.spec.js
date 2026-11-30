/* SPDX-License-Identifier: AGPL-3.0-only */

import { open, writeFile } from 'node:fs/promises';
import { withClipLoop } from '../../src/common/editor/audio-clip-loop.ts';
import { createSoundscaperProject } from '../../src/soundscaper/editor-project.ts';
import { createSoundscaperScapeNativeRuntime } from '../../src/soundscaper/editor-scape-native.ts';
import { createWavFixture, expect, test } from './audio-editor-test-fixtures.js';
import {
	bootEditor, chooseCommandAction, chooseDropdown, chooseFileAction, chooseNestedCommandAction, clipByName, closeClipProperties,
	collectClientErrors, disableNativeSavePicker, importFiles, openClipProperties, openExportDialog, readDownloadBytes, seekOnRuler,
} from './audio-editor-test-helpers.js';
import { installLiveOutputObserver } from './helpers/live-output-observer.js';
import { originPrivateFileSystemAvailable } from './helpers/storage-capabilities.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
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

test('Reverse plays the tail of a large imported PCM source from the start', async ({ page }, testInfo) => {
	test.setTimeout(90_000);
	const sampleRate = 48_000;
	const fixture = createWavFixture({ name: 'Large reversed audio.wav', frequency: 660, duration: 354, sampleRate });
	fixture.buffer.fill(0, 44, 44 + sampleRate * 4 * 120);
	const path = testInfo.outputPath(fixture.name);
	await writeFile(path, fixture.buffer);
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await importFiles(editor, [path], { timeout: 35_000 });
	const properties = await openClipProperties(page, editor, clipByName(editor, fixture.name));
	const reverse = properties.getByRole('switch', { name: 'Reverse', exact: true });
	await reverse.click();
	await expect(reverse).toBeChecked();
	await closeClipProperties(properties);
	await editor.getByRole('slider', { name: 'Playhead', exact: true }).press('Home');
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0), { timeout: 15_000 }).toBeGreaterThan(12_000);
	const audio = await page.evaluate(() => globalThis.__tracktionListening.streams[0].slice(3_000, 7_800));
	const cycles = audio.filter((value, frame) => frame > 0 && audio[frame - 1] <= 0 && value > 0).length;
	expect(Math.abs(cycles - 66)).toBeLessThanOrEqual(1);
	expect(Math.max(...audio.map(Math.abs))).toBeGreaterThan(.1);
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();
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
		const proof = globalThis.tracktionLongRender = { runs: 0, progress: [] };
		const observer = new MutationObserver(() => {
			const output = document.querySelector('[data-export-progress] output');
			if (output && proof.pending) proof.progress.push(Number.parseInt(output.textContent, 10));
		});
		observer.observe(document, { subtree: true, childList: true, characterData: true });
		globalThis.Worker = class extends Original {
			postMessage(message, ...options) {
				if (message.request?.kind === 'renderPcmStream') {
					proof.runs++;
					proof.pending = true;
					const finish = ({ data }) => {
						if (data.id !== message.id) return;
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
	const { runs, progress } = await page.evaluate(() => globalThis.tracktionLongRender);
	expect(runs).toBe(1);
	expect(progress.some(value => value > 0 && value < 70)).toBe(true);
	expect(progress.every((value, index) => index === 0 || value >= progress[index - 1])).toBe(true);
	expect(errors).toEqual([]);
});

test('Tracktion exports a twelve-minute stereo mix without browser-private file storage', async ({ page }) => await verifyTwelveMinuteMix(page));
test('Tracktion exports when the browser quota fits the WAV but not an intermediate mix', async ({ page, browserName }) => {
	test.skip(browserName !== 'chromium', 'The origin quota override requires Chromium.');
	await verifyTwelveMinuteMix(page, async () => {
		expect(await originPrivateFileSystemAvailable(page)).toBe(true);
		const session = await page.context().newCDPSession(page);
		const origin = new URL(page.url()).origin;
		const { usage } = await session.send('Storage.getUsageAndQuota', { origin });
		const quotaSize = usage + 192 * 1024 ** 2;
		await session.send('Storage.overrideQuotaForOrigin', { origin, quotaSize });
		const quota = await session.send('Storage.getUsageAndQuota', { origin });
		expect(quota.overrideActive).toBe(true);
		expect(quota.quota).toBe(quotaSize);
	});
});

async function verifyTwelveMinuteMix(page, restrictStorage) {
	test.setTimeout(120_000);
	const sampleRate = 48_000;
	const frameCount = 720 * sampleRate;
	const project = createSoundscaperProject({ sampleRate, title: 'Long loop',
		sources: [{ id: 'tone', storageKey: 'tone', sampleRate, channelCount: 1, frameCount: sampleRate, chunkFrames: sampleRate }],
		clips: [{ id: 'clip', sourceId: 'tone', timelineStartFrame: 0, durationFrames: frameCount, sourceDurationFrames: sampleRate,
			opaqueExtensions: withClipLoop({}, { periodFrames: sampleRate, offsetFrames: 0 }) }],
		tracks: [{ id: 'track', type: 'audio', clipIds: ['clip'] }],
	});
	const tone = Float32Array.from({ length: sampleRate }, (_, frame) => .2 * Math.sin(2 * Math.PI * 440 * frame / sampleRate));
	const archive = await createSoundscaperScapeNativeRuntime().exportScapeProject(project, {
		async getMediaAssetMetadata() { return null; },
		async loadMediaAsset() { return null; },
		async *readSourceChunks() { yield { index: 0, frames: sampleRate, channels: [tone] }; },
	});
	await disableNativeSavePicker(page);
	if (!restrictStorage) await page.addInitScript(() => Object.defineProperty(navigator.storage, 'getDirectory', { configurable: true, value: undefined }));
	const editor = await bootEditor(page, '/embed/en/');
	const choosing = page.waitForEvent('filechooser');
	await chooseFileAction(page, editor, 'Open');
	await (await choosing).setFiles({ name: 'long-loop.sscape', mimeType: 'application/zip', buffer: Buffer.from(await archive.blob.arrayBuffer()) });
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await restrictStorage?.();
	const dialog = await openExportDialog(page, editor);
	await chooseDropdown(page, dialog.locator('[data-export-field="bitDepth"]'), '16-bit PCM');
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	const warning = page.getByRole('dialog', { name: 'Large file warning', exact: true });
	const link = dialog.locator('[data-export-download]');
	const failed = page.getByRole('alert').filter({ hasText: 'The action failed' }).last();
	await expect(warning.or(link.filter({ visible: true })).or(failed)).toBeVisible({ timeout: 90_000 });
	await expect(failed).toHaveCount(0, { timeout: 1000 });
	if (await warning.isVisible()) await warning.getByRole('button', { name: 'Continue', exact: true }).click();
	await expect(link.filter({ visible: true }).or(failed)).toBeVisible({ timeout: 90_000 });
	await expect(failed).toHaveCount(0);
	const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
	const file = await open(await download.path(), 'r');
	try {
		const header = Buffer.alloc(256);
		await file.read(header, 0, header.length, 0);
		const data = header.indexOf('data', 12, 'ascii');
		expect(header.toString('ascii', 0, 4)).toBe('RIFF');
		expect(header.toString('ascii', 8, 12)).toBe('WAVE');
		expect(data).toBeGreaterThan(0);
		expect(header.readUInt32LE(data + 4)).toBe(frameCount * 2 * 2);
		const tail = Buffer.alloc(512);
		await file.read(tail, 0, tail.length, data + 8 + frameCount * 4 - tail.length);
		expect(Array.from({ length: tail.length / 2 }, (_, index) => Math.abs(tail.readInt16LE(index * 2))).some(value => value > 4000)).toBe(true);
	} finally { await file.close(); }
}
