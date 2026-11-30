/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { open, readFile, rm } from 'node:fs/promises';
import type { ElectronApplication, Page } from 'playwright-core';

import { legacySoundscaperArchive } from '../../native/soundscaper-tracktion/tests/legacy_project_fixture.ts';
import { inspectWavBlobPcm } from '../../src/common/editor/wav-import.js';
import { createWavBlobPcmChunkReader } from '../../src/common/editor/wav-pcm-chunk-reader.ts';
import { publishTracktionDesktopExport, readTracktionDesktopExport } from './tracktion-desktop-export-destination.ts';

type ExportWindow = Window & { tracktionRenderTest?: { start: number; end: number }[] };
export const tracktionExportSelection = Object.freeze({ startFrame: 4_101, endFrame: 33_203 });

export async function verifyTracktionExportAudio(page: Page, target: URL | ElectronApplication): Promise<void> {
	if (target instanceof URL) {
		await page.addInitScript(() => {
			Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
			const renders: NonNullable<ExportWindow['tracktionRenderTest']> = [];
			(window as ExportWindow).tracktionRenderTest = renders;
			window.Worker = new Proxy(window.Worker, { construct(target, args) {
				const worker = Reflect.construct(target, args) as Worker;
				if (!String(args[0]).endsWith('/tracktion/tracktion-project-worker.js')) return worker;
				const post = worker.postMessage.bind(worker);
				worker.postMessage = (message, transfer?: Transferable[] | StructuredSerializeOptions) => {
					if (message.request?.kind === 'renderPcm') renders.push({ start: message.request.start, end: message.request.end });
					if (Array.isArray(transfer)) post(message, transfer);
					else post(message, transfer);
				};
				return worker;
			} });
		});
		await page.goto(target.href);
	}
	const editor = page.locator('#kw-audio-editor-design-system[data-audio-editor-bound="true"]');
	await editor.waitFor();
	const previousProject = await editor.getAttribute('data-project-id');
	const archive = await legacySoundscaperArchive({ automation: 'hold', selection: tracktionExportSelection });
	await editor.locator('[data-aup4-input]').setInputFiles({ name: 'Selected mix.sscape', mimeType: 'application/zip',
		buffer: Buffer.from(await archive.arrayBuffer()) });
	await page.waitForFunction((previous) => {
		const current = document.querySelector('#kw-audio-editor-design-system')?.getAttribute('data-project-id');
		return current && current !== previous;
	}, previousProject);
	await verifySelectedTracktionWav(page, target instanceof URL ? undefined : target);
	if (target instanceof URL) {
		const calls = await page.evaluate(() => (window as ExportWindow).tracktionRenderTest);
		assert.deepEqual(calls, [{ start: 0, end: tracktionExportSelection.endFrame }]);
	}
}

export async function verifyReopenedTracktionExport(page: Page, app: ElectronApplication): Promise<void> {
	await verifySelectedTracktionWav(page, app);
}

export async function verifySelectedTracktionWav(page: Page, app?: ElectronApplication): Promise<void> {
	const editor = page.locator('#kw-audio-editor-design-system[data-audio-editor-bound="true"]');
	await editor.getByText('<Lead>', { exact: true }).first().waitFor();
	await editor.and(page.locator(':not([data-project-activation-pending])')).waitFor();
	await editor.getByRole('menubar', { name: 'Application menu', exact: true }).getByRole('menuitem', { name: 'File', exact: true }).press('Enter');
	await page.getByRole('menu', { name: 'File', exact: true }).getByRole('menuitem', { name: /^Export audio(?:\s|$)/u }).first().click();
	const dialog = page.getByRole('dialog', { name: 'Export audio', exact: true });
	await dialog.locator('[data-export-field="output"]').getByRole('button').click();
	await page.getByRole('option', { name: 'Current selection', exact: true }).click();
	let bytes: Uint8Array<ArrayBuffer>;
	if (app) {
		bytes = await readTracktionDesktopExport(app, dialog);
	} else {
		await dialog.getByRole('button', { name: 'Export', exact: true }).click();
		await dialog.locator('[data-export-download]').waitFor({ timeout: 20_000 });
		bytes = await readBrowserDownload(page);
	}
	const blob = new Blob([bytes]);
	const descriptor = await inspectWavBlobPcm(blob);
	const selection = tracktionExportSelection;
	assert.equal(descriptor.sampleFormat, 'int24');
	assert.equal(descriptor.sampleRate, 48_000);
	assert.equal(descriptor.frameCount, selection.endFrame - selection.startFrame);
	const { channels: [left, right] } = await createWavBlobPcmChunkReader(blob, { descriptor }).readChunk(0);
	assert.ok(left && right && Math.abs(Number(left[211]) - 0.125) < 1e-6 && Math.abs(Number(right[211]) + 0.25) < 1e-6);
	const afterGainChange = 26_000 - selection.startFrame;
	assert.ok(Math.abs(Number(left[afterGainChange]) - 0.0625) < 1e-6 && Math.abs(Number(right[afterGainChange]) + 0.125) < 1e-6);
}

async function readBrowserDownload(page: Page): Promise<Uint8Array<ArrayBuffer>> {
	const download = page.locator('[data-export-download]');
	const [saved] = await Promise.all([page.waitForEvent('download'), download.click()]);
	const path = await saved.path();
	assert.ok(path);
	return Uint8Array.from(await readFile(path));
}

export async function verifyEntireDesktopTracktionWav(page: Page, app: ElectronApplication, frameCount: number): Promise<void> {
	const dialog = page.getByRole('dialog', { name: 'Export audio', exact: true });
	await dialog.locator('[data-export-field="output"]').getByRole('button').click();
	await page.getByRole('option', { name: 'Entire project', exact: true }).click();
	const path = await publishTracktionDesktopExport(app, dialog);
	const file = await open(path, 'r');
	try {
		const { size } = await file.stat();
		const source = { size, slice(start: number, end: number) {
			return { async arrayBuffer() {
				const bytes = new Uint8Array(end - start);
				const { bytesRead } = await file.read(bytes, 0, bytes.length, start);
				assert.equal(bytesRead, bytes.length);
				return bytes.buffer;
			} };
		} };
		const descriptor = await inspectWavBlobPcm(source);
		assert.equal(descriptor.sampleFormat, 'int24');
		assert.equal(descriptor.channelCount, 2);
		assert.equal(descriptor.sampleRate, 48_000);
		assert.equal(descriptor.frameCount, frameCount);
		const reader = createWavBlobPcmChunkReader(source, { descriptor, chunkFrames: 4096 });
		const { channels: [left, right], final } = await reader.readChunk(reader.chunkCount - 1);
		assert.ok(final && left && right && Math.abs(Number(left.at(-1)) - 0.0625) < 1e-6 && Math.abs(Number(right.at(-1)) + 0.125) < 1e-6);
	} finally {
		await file.close();
		await rm(path, { force: true });
	}
}
