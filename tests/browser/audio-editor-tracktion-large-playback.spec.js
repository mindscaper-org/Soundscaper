/* SPDX-License-Identifier: AGPL-3.0-only */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { legacySoundscaperArchive } from '../../native/soundscaper-tracktion/tests/legacy_project_fixture.ts';
import { tracktionExportSelection, verifySelectedTracktionWav } from '../../scripts/lib/tracktion-export-audio-check.ts';
import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor } from './audio-editor-test-helpers.js';

test('Play and Export Audio use Tracktion for a 72 MB browser project', async ({ page }) => {
	test.setTimeout(120_000);
	await page.addInitScript(() => {
		Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
		const observed = { archives: [], plays: 0, renders: [] };
		globalThis.tracktionLargePlayback = observed;
		window.Worker = new Proxy(window.Worker, { construct(target, args) {
			const worker = Reflect.construct(target, args);
			if (!String(args[0]).endsWith('/tracktion/tracktion-project-worker.js')) return worker;
			const plays = new Set();
			const post = worker.postMessage.bind(worker);
			worker.postMessage = (message, transfer) => {
				if (message.request?.kind === 'openPlaybackArchive') {
					observed.archives.push(message.input instanceof Blob ? message.input.size : null);
				}
				if (message.request?.kind === 'play') plays.add(message.id);
				if (message.request?.kind === 'renderPcm') observed.renders.push({ start: message.request.start, end: message.request.end });
				post(message, transfer);
			};
			worker.addEventListener('message', ({ data }) => {
				if (plays.delete(data.id) && data.value?.playing === true) observed.plays++;
			});
			return worker;
		} });
	});
	const directory = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-large-'));
	try {
		const archive = await legacySoundscaperArchive({ automation: 'hold', durationFrames: 9_000_000, selection: tracktionExportSelection });
		expect(archive.size).toBeGreaterThan(65 * 1024 * 1024);
		const source = join(directory, 'Large mix.sscape');
		await writeFile(source, new Uint8Array(await archive.arrayBuffer()));
		const editor = await bootEditor(page, '/embed/en/');
		const canInspectScratch = await page.evaluate(async () => {
			try { return Boolean(await navigator.storage?.getDirectory?.()); }
			catch { return false; }
		});
		await editor.locator('[data-aup4-input]').setInputFiles(source);
		await expect(editor.getByText('<Lead>', { exact: true }).first()).toBeVisible({ timeout: 30_000 });
		await expect(editor.and(page.locator(':not([data-project-activation-pending])'))).toBeVisible({ timeout: 30_000 });
		const play = editor.getByRole('button', { name: 'Play', exact: true });
		const pause = editor.getByRole('button', { name: 'Pause', exact: true });
		const observed = () => page.evaluate(() => globalThis.tracktionLargePlayback);
		await play.click();
		await expect.poll(async () => (await observed()).plays, { timeout: 15_000 }).toBe(1);
		await expect.poll(async () => Number(await editor.locator('[data-playhead]').getAttribute('aria-valuenow'))).toBeGreaterThan(480);
		await pause.click();
		await play.click();
		await expect.poll(async () => (await observed()).plays).toBe(2);
		const { archives } = await observed();
		expect(archives).toHaveLength(1);
		expect(archives[0]).toBeGreaterThan(65 * 1024 * 1024);
		await editor.getByRole('button', { name: 'Stop', exact: true }).click();
		await verifySelectedTracktionWav(page, true);
		expect((await observed()).renders).toEqual([{ start: 0, end: tracktionExportSelection.endFrame }]);
		if (canInspectScratch) await expect.poll(() => page.evaluate(async () => {
			try {
				const root = await navigator.storage.getDirectory();
				const scratch = await root.getDirectoryHandle('audio-editor-exports');
				for await (const name of scratch.keys()) if (name.endsWith('-tracktion-project.sscape')) return false;
				return true;
			} catch (error) {
				if (error.name === 'NotFoundError') return true;
				throw error;
			}
		})).toBe(true);
	} finally { await rm(directory, { recursive: true, force: true }); }
});
