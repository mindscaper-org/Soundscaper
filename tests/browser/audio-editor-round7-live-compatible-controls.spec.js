/* SPDX-License-Identifier: AGPL-3.0-only */

import { createWavFixture, expect, test } from './audio-editor-test-fixtures.js';
import { addRackEffect, bootEditor, chooseCommandAction, commitInput, importFiles, openEffectsForTrack } from './audio-editor-test-helpers.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';

test.use({ browserCoverage: false, bypassCSP: true });

test('changing live Noise Reduction sensitivity updates the running Tracktion insert', async ({ page }) => {
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/embed/en/');
	await importFiles(editor, [createWavFixture({ name: 'continuous noise reduction recording.wav',
		frequency: 1000, duration: 16, channelCount: 1, channelAmplitudes: [.6] })]);
	await chooseCommandAction(page, editor, 'Select', 'Select all');
	const panel = await openEffectsForTrack(editor, 1);
	await addRackEffect(page, panel, 'track', 'Noise Reduction');
	const dialog = page.getByRole('dialog', { name: 'Noise Reduction', exact: true });
	await dialog.getByRole('button', { name: 'Get noise profile', exact: true }).click();
	await expect(dialog.getByRole('button', { name: 'Replace noise profile', exact: true })).toBeVisible();
	await commitInput(dialog.locator('[data-effect-param="reductionDb"] input[type="number"]'), '0');
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect(editor.getByRole('button', { name: 'Pause', exact: true })).toBeVisible({ timeout: 15_000 });
	await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0)).toBeGreaterThan(8192);
	await commitInput(dialog.locator('[data-effect-param="sensitivity"] input[type="number"]'), '7');
	await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.rackEdits.some(
		({ effectType, settings }) => effectType === 'audacity-noise-reduction' && settings.sensitivity === 7 && settings.reductionDb === 0,
	))).toBe(true);
	const before = await page.evaluate(() => globalThis.__tracktionListening.streams[0].length);
	const input = dialog.locator('[data-effect-param="reductionDb"] input[type="number"]');
	await commitInput(input, '24');
	await expect.poll(() => page.evaluate(({ before }) => {
		const { rackEdits, streams } = globalThis.__tracktionListening;
		const change = rackEdits.find(({ settings }) => settings?.reductionDb === 24);
		const start = (change?.frame ?? before) + 24_000;
		const settled = streams[0].slice(start, start + 4_800);
		if (!change || settled.length < 4_800) return 1;
		return Math.max(...settled.map(Math.abs));
	}, { before }), { timeout: 10_000 }).toBeLessThan(.12);
	await expect(editor.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
	expect(await page.evaluate(() => globalThis.__tracktionListening.streams.length)).toBe(1);
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();
});
