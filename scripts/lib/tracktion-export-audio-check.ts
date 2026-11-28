/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { Page } from 'playwright-core';

import { legacySoundscaperArchive } from '../../native/soundscaper-tracktion/tests/legacy_project_fixture.ts';
import { inspectWavBlobPcm } from '../../src/common/editor/wav-import.js';
import { createWavBlobPcmChunkReader } from '../../src/common/editor/wav-pcm-chunk-reader.ts';

type ExportWindow = Window & { tracktionRenderTest?: { start: number; end: number }[]; tracktionExportBlob?: Blob };
export const tracktionExportSelection = Object.freeze({ startFrame: 4_101, endFrame: 33_203 });

export async function verifyTracktionExportAudio(page: Page, url?: URL): Promise<void> {
	if (url) {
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
		await page.goto(url.href);
	} else await captureDesktopWav(page);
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
	await verifySelectedTracktionWav(page, Boolean(url));
	if (url) {
		const calls = await page.evaluate(() => (window as ExportWindow).tracktionRenderTest);
		assert.deepEqual(calls, [{ start: 0, end: tracktionExportSelection.endFrame }]);
	}
}

export async function verifyReopenedTracktionExport(page: Page): Promise<void> {
	await captureDesktopWav(page);
	await verifySelectedTracktionWav(page, false);
}

export async function captureDesktopWav(page: Page): Promise<void> {
	await page.evaluate(() => {
		Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
		const create = URL.createObjectURL.bind(URL);
		URL.createObjectURL = (value: Blob | MediaSource) => {
			if (value instanceof Blob && /audio\/(?:x-)?wav/u.test(value.type)) (window as ExportWindow).tracktionExportBlob = value;
			return create(value);
		};
	});
}

export async function verifySelectedTracktionWav(page: Page, browser: boolean): Promise<void> {
	const editor = page.locator('#kw-audio-editor-design-system[data-audio-editor-bound="true"]');
	await editor.getByText('<Lead>', { exact: true }).first().waitFor();
	await editor.and(page.locator(':not([data-project-activation-pending])')).waitFor();
	await editor.getByRole('menubar', { name: 'Application menu', exact: true }).getByRole('menuitem', { name: 'File', exact: true }).press('Enter');
	await page.getByRole('menu', { name: 'File', exact: true }).getByRole('menuitem', { name: /^Export audio(?:\s|$)/u }).first().click();
	const dialog = page.getByRole('dialog', { name: 'Export audio', exact: true });
	await dialog.locator('[data-export-field="output"]').getByRole('button').click();
	await page.getByRole('option', { name: 'Current selection', exact: true }).click();
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	const download = dialog.locator('[data-export-download]');
	await download.waitFor({ timeout: 20_000 });
	const blob = new Blob([await (browser ? readBrowserDownload(page) : readDesktopOutput(page))]);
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

export async function readDesktopOutput(page: Page): Promise<Uint8Array<ArrayBuffer>> {
	const bytes = await page.evaluate(async () => {
		const blob = (window as ExportWindow).tracktionExportBlob;
		return blob && Array.from(new Uint8Array(await blob.arrayBuffer()));
	});
	assert.ok(bytes, 'The existing desktop export published a WAV payload.');
	return Uint8Array.from(bytes);
}

export async function verifyEntireDesktopTracktionWav(page: Page, frameCount: number): Promise<void> {
	const dialog = page.getByRole('dialog', { name: 'Export audio', exact: true });
	await dialog.locator('[data-export-field="output"]').getByRole('button').click();
	await page.getByRole('option', { name: 'Entire project', exact: true }).click();
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	await page.waitForFunction(minimum => ((window as ExportWindow).tracktionExportBlob?.size ?? 0) > minimum, frameCount * 6);
	const size = await page.evaluate(() => (window as ExportWindow).tracktionExportBlob!.size);
	const source = { size, slice(start: number, end: number) {
		return { arrayBuffer: async () => Uint8Array.from(await page.evaluate(async ([from, to]) =>
			Array.from(new Uint8Array(await (window as ExportWindow).tracktionExportBlob!.slice(from, to).arrayBuffer())), [start, end])).buffer };
	} };
	const descriptor = await inspectWavBlobPcm(source);
	assert.equal(descriptor.sampleFormat, 'int24');
	assert.equal(descriptor.channelCount, 2);
	assert.equal(descriptor.sampleRate, 48_000);
	assert.equal(descriptor.frameCount, frameCount);
	const reader = createWavBlobPcmChunkReader(source, { descriptor, chunkFrames: 4096 });
	const { channels: [left, right], final } = await reader.readChunk(reader.chunkCount - 1);
	assert.ok(final && left && right && Math.abs(Number(left.at(-1)) - 0.0625) < 1e-6 && Math.abs(Number(right.at(-1)) + 0.125) < 1e-6);
}
