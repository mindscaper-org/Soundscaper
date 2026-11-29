/* SPDX-License-Identifier: AGPL-3.0-only */

import { createWavFixture, expect, test } from './audio-editor-test-fixtures.js';
import { addRackEffect, bootEditor, commitInput, importFiles, openEffectsForTrack } from './audio-editor-test-helpers.js';

import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';

test.use({ browserCoverage: false, bypassCSP: true });

test('reducing live Noise gate attenuation keeps a below-threshold recording closed', async ({ page }) => {
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/embed/en/');
	await importFiles(editor, [createWavFixture({ name: 'quiet gate floor recording.wav',
		frequency: 1000, duration: 16, channelCount: 2, channelAmplitudes: [.1, .1] })]);
	const panel = await openEffectsForTrack(editor, 1);
	await addRackEffect(page, panel, 'track', 'Noise gate');
	const dialog = page.getByRole('dialog', { name: 'Noise gate', exact: true });
	for (const [parameter, value] of [['threshold', '-6'], ['attack', '1'],
		['hold', '0'], ['release', '4000'], ['rangeDb', '-80']]) {
		await commitInput(dialog.locator(`[data-effect-param="${parameter}"] input[type="number"]`), value);
	}
	await editor.getByRole('button', { name: 'Play', exact: true }).press('Enter');
	await expect.poll(() => page.evaluate(() => {
		const pcm = globalThis.__tracktionListening.streams[0];
		return Math.max(0, ...(pcm?.slice(-1024) ?? []).map(Math.abs));
	})).toBeGreaterThan(.000009);
	expect(await page.evaluate(() => Math.max(...globalThis.__tracktionListening.streams[0].slice(-1024).map(Math.abs)))).toBeLessThan(.000011);

	await commitInput(dialog.locator('[data-effect-param="rangeDb"] input[type="number"]'), '-60');
	await expect.poll(() => page.evaluate(() => {
		const { rackEdits, streams } = globalThis.__tracktionListening;
		const edit = rackEdits.find(({ settings }) => settings.rangeDb === -60);
		return edit && streams[0].length >= edit.frame + 16_000;
	})).toBe(true);
	const { maximumPeak, settledPeak, streams } = await page.evaluate(() => {
		const { rackEdits, streams } = globalThis.__tracktionListening;
		const { frame } = rackEdits.find(({ settings }) => settings.rangeDb === -60);
		const samples = streams[0];
		return { maximumPeak: Math.max(...samples.slice(frame, frame + 16_000).map(Math.abs)),
			settledPeak: Math.max(...samples.slice(frame + 14_000, frame + 16_000).map(Math.abs)), streams: streams.length };
	});
	expect(maximumPeak).toBeLessThan(.000102);
	expect(settledPeak).toBeGreaterThan(.000098);
	expect(streams).toBe(1);
	await editor.getByRole('button', { name: 'Stop', exact: true }).press('Enter');
});
