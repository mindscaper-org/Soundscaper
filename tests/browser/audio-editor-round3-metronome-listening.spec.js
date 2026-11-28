/* SPDX-License-Identifier: AGPL-3.0-only */

import { createWavFixture, expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, importFiles } from './audio-editor-test-helpers.js';
import { installTracktionListeningCapture, toggleVisibleMetronome } from './helpers/tracktion-listening-capture.js';

test.use({ bypassCSP: true });

test('Playback volume also mutes the enabled metronome', async ({ page }) => {
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/embed/en/');
	await importFiles(editor, [createWavFixture({
		name: 'Silence.wav', frequency: 200, duration: 6, channelCount: 1, channelAmplitudes: [0],
	})]);
	const metronome = await toggleVisibleMetronome(page, editor);
	const volume = editor.getByRole('slider', { name: 'Playback volume', exact: true });
	await volume.fill('0');
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	const frames = () => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0);
	await expect.poll(frames).toBeGreaterThan(24_000);
	const muted = await frames();
	expect(await page.evaluate(() => globalThis.__tracktionListening.streams[0].every(sample => sample === 0))).toBe(true);

	await volume.fill('1');
	await expect.poll(() => page.evaluate((offset) => globalThis.__tracktionListening.streams[0]
		.slice(offset).some(sample => Math.abs(sample) > .04), muted)).toBe(true);

	await metronome.click();
	const toggled = await frames();
	await expect.poll(frames).toBeGreaterThan(toggled + 34_000);
	expect(await page.evaluate((offset) => globalThis.__tracktionListening.streams[0]
		.slice(offset + 8_192).every(sample => sample === 0), toggled)).toBe(true);
	const { settings, legacyClicks } = await page.evaluate(() => globalThis.__tracktionListening);
	expect(settings.map(({ gain, enabled }) => [gain, enabled])).toEqual([[0, true], [1, true], [1, false]]);
	expect(legacyClicks).toBe(0);
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();
});
