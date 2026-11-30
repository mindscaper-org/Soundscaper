/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test } from './audio-editor-test-fixtures.js';
import { addRackEffect, bootEditor, closeDialog, waitForProjectActivation, openEffectsForTrack } from './audio-editor-test-helpers.js';
import { liveEffectToneProject } from './fixtures/live-effect-tone-project.ts';
import { installLiveOutputObserver, waitForLiveOutputObserver } from './helpers/live-output-observer.js';

// Permit the test-only blob worklet without changing the shipped script policy.
test.use({ browserCoverage: false, bypassCSP: true });

for (const name of ['Graphic EQ', 'Filter Curve EQ']) test(`a live ${name} edit preserves the audible recording at unchanged FIR length`, async ({ page }) => {
	await installLiveOutputObserver(page, '__round6EqOutput');
	const editor = await bootEditor(page, '/embed/en/');
	const { projectId, file } = await liveEffectToneProject();
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', projectId);
	await waitForProjectActivation(editor);
	const panel = await openEffectsForTrack(editor, 0);
	await addRackEffect(page, panel, 'track', name);
	const dialog = page.getByRole('dialog', { name, exact: true });
	const curve = name === 'Filter Curve EQ';
	const control = curve ? dialog.getByRole('group', { name: 'Equalization curve', exact: true }).getByRole('button').first()
		: dialog.getByRole('slider', { name: '1000 Hz', exact: true });
	await control.focus();
	await waitForLiveOutputObserver(page);
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.evaluate(() => window.__round6EqOutput.some(sample => sample.rms > .2))).toBe(true);
	const healthyAt = await page.evaluate(() => window.__round6EqOutput.at(-1).time);
	await expect.poll(() => page.evaluate(time => window.__round6EqOutput.at(-1).time - time, healthyAt)).toBeGreaterThan(.3);
	const healthy = await page.evaluate(time => window.__round6EqOutput.filter(sample => sample.time > time), healthyAt);
	expect(Math.min(...healthy.map(sample => sample.rms))).toBeGreaterThan(.2);
	const baselineRms = healthy.reduce((sum, sample) => sum + sample.rms, 0) / healthy.length;
	const changedAt = await page.evaluate(() => window.__round6EqOutput.at(-1).time);
	await control.focus();
	if (curve) {
		for (const gain of [1, 2, 3]) {
			await control.press('Shift+ArrowUp');
			await expect(control).toHaveAttribute('aria-label', `20.0 Hz, ${gain}.0 dB`);
		}
	} else {
		await control.press('ArrowUp');
		await expect(control).toHaveAttribute('aria-valuenow', '1');
	}
	await expect.poll(() => page.evaluate(time => window.__round6EqOutput.at(-1).time - time, changedAt)).toBeGreaterThan(.4);
	await expect.poll(() => page.evaluate(time => {
		const samples = window.__round6EqOutput.filter(sample => sample.time > time + .25);
		return samples.length ? samples.reduce((sum, sample) => sum + sample.rms, 0) / samples.length : 0;
	}, changedAt)).toBeGreaterThan(baselineRms * 1.06);
	const changed = await page.evaluate(time => window.__round6EqOutput.filter(sample => sample.time > time), changedAt);
	console.log(`live ${name} edit native output`, {
		beforeMinimumRms: Math.min(...healthy.map(sample => sample.rms)),
		afterMinimumRms: Math.min(...changed.map(sample => sample.rms)),
		lostFrames: changed.filter(sample => sample.rms < .01).length * 256,
	});
	expect(Math.min(...changed.map(sample => sample.rms))).toBeGreaterThan(.2);
	await closeDialog(dialog);
	await editor.getByRole('button', { name: 'Stop', exact: true }).press('Enter');
});
