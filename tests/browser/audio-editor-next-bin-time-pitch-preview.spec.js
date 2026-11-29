/* SPDX-License-Identifier: AGPL-3.0-only */

import { createWavFixture, expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, clipByName, closeClipProperties, collectClientErrors, importFiles, openClipProperties } from './audio-editor-test-helpers.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';

test.use({ bypassCSP: true });

for (const mode of ['pitch', 'tempo']) test(`Project Bin ${mode} audition uses the Tracktion transport`, async ({ page }) => {
	await installTracktionListeningCapture(page);
	await page.addInitScript(() => {
		const probe = globalThis.__binPlayback = { holdOpen: false, heldOpen: false, canceledOpen: false, fallbackRenders: 0, selections: [] };
		const held = new WeakMap();
		const post = Worker.prototype.postMessage;
		Worker.prototype.postMessage = function (message, ...ports) {
			const request = message?.request;
			if (request?.kind === 'openPlaybackArchive' && probe.holdOpen) {
				probe.holdOpen = false;
				probe.heldOpen = true;
				held.set(this, [message, ...ports]);
				return;
			}
			const opening = held.get(this);
			if (opening && message?.cancelPlaybackArchive === opening[0].id) {
				probe.canceledOpen = true;
				held.delete(this);
				Reflect.apply(post, this, opening);
			}
			if (request?.kind === 'playSelection') probe.selections.push(request);
			if (message?.type === 'render' && typeof message.wasmUrl === 'string') probe.fallbackRenders += 1;
			return Reflect.apply(post, this, [message, ...ports]);
		};
	});
	const errors = collectClientErrors(page);
	const editor = await bootEditor(page, '/embed/en/');
	const audition = createWavFixture({ name: `Bin ${mode}.wav`, frequency: 440, duration: 3, channelCount: 1 });
	const bed = createWavFixture({ name: 'Timeline.wav', frequency: 330, duration: 2, channelCount: 1 });
	await importFiles(editor, [audition, bed]);
	const clip = clipByName(editor, audition.name);
	const properties = await openClipProperties(page, editor, clip, { additional: false });
	const field = properties.getByRole('textbox', { name: mode === 'pitch' ? 'Pitch' : 'Speed', exact: true });
	const value = mode === 'pitch' ? '3' : '200';
	await field.fill(value);
	await field.press('Enter');
	await expect(field).toHaveValue(value);
	await closeClipProperties(properties);
	await clip.locator('.clip-header').click({ button: 'right' });
	await page.getByRole('menuitem', { name: 'Move to Project bin', exact: true }).click();
	const card = editor.getByRole('listitem', { name: `Project bin: Bin ${mode}`, exact: true });
	const playBin = card.getByRole('button', { name: /^Play:/u });
	const pauseBin = card.getByRole('button', { name: /^Pause:/u });
	const frames = stream => page.evaluate(index => globalThis.__tracktionListening.streams[index]?.length ?? 0, stream);

	const fallbackCount = await page.evaluate(() => globalThis.__binPlayback.fallbackRenders);
	if (mode === 'pitch') {
		await page.evaluate(() => { globalThis.__binPlayback.holdOpen = true; });
		await playBin.click();
		await expect.poll(() => page.evaluate(() => globalThis.__binPlayback.heldOpen)).toBe(true);
		await pauseBin.click();
		await expect(playBin).toBeVisible();
		await expect.poll(() => page.evaluate(() => globalThis.__binPlayback.canceledOpen)).toBe(true);
		expect(await frames(0)).toBe(0);
	}

	await playBin.click();
	await expect.poll(() => frames(0)).toBeGreaterThan(8_192);
	await expect(pauseBin).toBeVisible();
	await expectFrequency(page, 0, mode === 'pitch' ? 440 * 2 ** (3 / 12) : 440);
	expect(await page.evaluate(() => globalThis.__binPlayback.fallbackRenders)).toBe(fallbackCount);

	if (mode === 'pitch') {
		await pauseBin.click();
		await playBin.click();
		await expect.poll(() => frames(1)).toBeGreaterThan(8_192);
		const ranges = await page.evaluate(() => globalThis.__binPlayback.selections);
		expect(ranges.map(({ end }) => end)).toEqual([144_000, 144_000]);
		expect(ranges[1].start).toBeGreaterThan(ranges[0].start);
		await editor.getByRole('button', { name: 'Play', exact: true }).click();
		await expect(playBin).toBeVisible();
		await expect.poll(() => frames(2)).toBeGreaterThan(8_192);
		await expectFrequency(page, 2, 330);
		await editor.getByRole('button', { name: 'Stop', exact: true }).click();
	} else {
		await expect(playBin).toBeVisible();
		expect(await frames(0)).toBe(72_000);
	}
	await expect(editor.getByRole('alert')).toHaveCount(0);
	expect(errors).toEqual([]);
});

async function expectFrequency(page, stream, expected) {
	const pcm = await page.evaluate(index => globalThis.__tracktionListening.streams[index].slice(2_048, 8_192), stream);
	const crossings = pcm.reduce((count, sample, index) => count + (pcm[index - 1] <= 0 && sample > 0 ? 1 : 0), 0);
	expect(Math.max(...pcm.map(Math.abs))).toBeGreaterThan(.05);
	expect(Math.abs(crossings * 48_000 / pcm.length - expected)).toBeLessThan(10);
}
