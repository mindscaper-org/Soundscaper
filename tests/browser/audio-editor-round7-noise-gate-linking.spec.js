/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test } from './audio-editor-test-fixtures.js';
import { addRackEffect, bootEditor, chooseDropdown, commitInput, waitForProjectActivation, openEffectsForTrack } from './audio-editor-test-helpers.js';
import { liveEffectToneProject } from './fixtures/live-effect-tone-project.ts';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';

test.use({ browserCoverage: false, bypassCSP: true });

test('linking a running Noise gate immediately shares its sounding channel gain', async ({ page }) => {
	await installTracktionListeningCapture(page, [0, 1]);
	const editor = await bootEditor(page, '/embed/en/');
	const { projectId, file } = await liveEffectToneProject([.6, .006]);
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', projectId);
	await waitForProjectActivation(editor);
	const panel = await openEffectsForTrack(editor, 0);
	await addRackEffect(page, panel, 'track', 'Noise gate');
	const dialog = page.getByRole('dialog', { name: 'Noise gate', exact: true });
	await commitInput(dialog.locator('[data-effect-param="attack"] input[type="number"]'), '1000');
	const linking = dialog.getByRole('group', { name: 'Stereo linking', exact: true });
	await chooseDropdown(page, linking, 'Independent channels');
	await editor.getByRole('button', { name: 'Play', exact: true }).press('Enter');
	await expect.poll(() => page.evaluate(() => {
		const pcm = globalThis.__tracktionListening.streams[0];
		return Math.max(0, ...(pcm?.slice(-2048) ?? []).filter((_, index) => index % 2 === 0).map(Math.abs));
	})).toBeGreaterThan(.59);
	const before = await page.evaluate(() => {
		const pcm = globalThis.__tracktionListening.streams[0].slice(-2048);
		const left = Math.max(...pcm.filter((_, index) => index % 2 === 0).map(Math.abs));
		const right = Math.max(...pcm.filter((_, index) => index % 2 === 1).map(Math.abs));
		return right / left;
	});
	expect(before).toBeLessThan(.001);

	await chooseDropdown(page, linking, 'Link channels');
	await expect.poll(() => page.evaluate(() => {
		const { rackEdits, streams } = globalThis.__tracktionListening;
		const edit = rackEdits.find(({ settings }) => settings.stereoLink === 1);
		return edit?.settings.attack === 1 && streams[0].length >= (edit.frame + 16_800) * 2;
	})).toBe(true);
	const { ratios, streams } = await page.evaluate(() => {
		const { rackEdits, streams } = globalThis.__tracktionListening;
		const { frame } = rackEdits.find(({ settings }) => settings.stereoLink === 1);
		const pcm = streams[0];
		const ratios = Array.from({ length: 8 }, (_, block) => {
			const start = frame + 7200 + block * 1024;
			const samples = pcm.slice(start * 2, (start + 1024) * 2);
			const left = Math.max(...samples.filter((_, index) => index % 2 === 0).map(Math.abs));
			const right = Math.max(...samples.filter((_, index) => index % 2 === 1).map(Math.abs));
			return right / left;
		});
		return { ratios, streams: streams.length };
	});
	expect(Math.min(...ratios)).toBeGreaterThan(.009);
	expect(Math.max(...ratios)).toBeLessThan(.011);
	expect(streams).toBe(1);
	await editor.getByRole('button', { name: 'Stop', exact: true }).press('Enter');
});
