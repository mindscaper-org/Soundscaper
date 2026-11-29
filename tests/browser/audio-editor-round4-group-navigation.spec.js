/* SPDX-License-Identifier: AGPL-3.0-only */

import { readWavePcm } from '../helpers/read-wave-pcm.ts';
import { createWavFixture, expect, test, toneA } from './audio-editor-test-fixtures.js';
import {
	bootEditor, chooseNestedCommandAction, clickClipInterior, clipByName, disableNativeSavePicker, importFiles, openNestedCommandMenu,
} from './audio-editor-test-helpers.js';
import { exportSamples } from './helpers/round2-audio-export.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';

test('Next clip selects all members of an authored clip group', async ({ page }) => {
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await importFiles(editor, [toneA]);
	const split = editor.getByRole('button', { name: 'Split tool', exact: true });
	await split.click();
	await clickClipInterior(page, clipByName(editor, toneA.name), 0.25);
	await clickClipInterior(page, clipByName(editor, toneA.name).nth(1), 2 / 3);
	await split.click();
	const clips = clipByName(editor, toneA.name);
	await expect(clips).toHaveCount(3);
	await clips.nth(1).locator('.clip-header').click();
	await clips.nth(2).locator('.clip-header').click({ modifiers: ['Shift'] });
	await chooseNestedCommandAction(page, editor, 'Edit', ['Audio clips', 'Group clips']);
	await expect(clips.nth(1).locator('.clip-display')).toHaveAttribute('data-selected', 'true');
	await expect(clips.nth(2).locator('.clip-display')).toHaveAttribute('data-selected', 'true');
	await chooseNestedCommandAction(page, editor, 'Select', ['Select none']);
	await chooseNestedCommandAction(page, editor, 'Select', ['Audio clips', 'Next clip']);
	await expect(clips.nth(0).locator('.clip-display')).toHaveAttribute('data-selected', 'true');
	await chooseNestedCommandAction(page, editor, 'Select', ['Audio clips', 'Next clip']);
	await expect(clips.nth(1).locator('.clip-display')).toHaveAttribute('data-selected', 'true');
	await expect(clips.nth(2).locator('.clip-display')).toHaveAttribute('data-selected', 'true');
	await expect(clips.nth(0).locator('.clip-display')).toHaveAttribute('data-selected', 'false');
	const audioMenu = await openNestedCommandMenu(page, editor, 'Select', ['Audio clips']);
	await audioMenu.getByRole('menuitem', { name: /^Previous clip(?:\s+Alt\+,)?$/ }).press('Enter');
	await expect(audioMenu).toBeHidden();
	await expect(clips.nth(0).locator('.clip-display')).toHaveAttribute('data-selected', 'true');
	await expect(clips.nth(1).locator('.clip-display')).toHaveAttribute('data-selected', 'false');
	await expect(clips.nth(2).locator('.clip-display')).toHaveAttribute('data-selected', 'false');
});

test.describe('Tracktion clip groups', () => {
	test.use({ browserCoverage: false, bypassCSP: true });

	test('grouping clips across tracks keeps native playback and WAV delivery', async ({ page }) => {
		await installTracktionListeningCapture(page);
		await observeTracktionRenders(page);
		await disableNativeSavePicker(page);
		const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
		const lead = createWavFixture({ name: 'Grouped voice.wav', frequency: 400, duration: .75, channelAmplitudes: [.125, .125] });
		const bed = createWavFixture({ name: 'Grouped bed.wav', frequency: 600, duration: .5, channelAmplitudes: [.25, .25] });
		await importFiles(editor, [lead, bed]);
		await clipByName(editor, lead.name).locator('.clip-header').click();
		await clipByName(editor, bed.name).locator('.clip-header').click({ modifiers: ['Shift'] });
		await chooseNestedCommandAction(page, editor, 'Edit', ['Audio clips', 'Group clips']);
		await chooseNestedCommandAction(page, editor, 'Select', ['Select none']);
		await clipByName(editor, lead.name).locator('.clip-header').click();
		await expect(clipByName(editor, bed.name).locator('.clip-display')).toHaveAttribute('data-selected', 'true');
		const play = editor.getByRole('button', { name: 'Play', exact: true });
		await play.click();
		await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0), { timeout: 12_000 })
			.toBeGreaterThan(33_000);
		const frames = [6_015, 6_030, 12_015, 33_030];
		const listening = await page.evaluate(frames => frames.map(frame => globalThis.__tracktionListening.streams[0][frame]), frames);
		await play.waitFor();
		const delivered = await exportSamples(page, editor);
		expect(delivered).toHaveLength(36_000);
		expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: 36_000 }]);
		const [voice, ambience] = [lead, bed].map(file => readWavePcm(file.buffer).channels[0]);
		frames.forEach((frame, index) => {
			const expected = voice[frame] + (ambience[frame] ?? 0);
			expect(listening[index]).toBeCloseTo(expected, 5);
			expect(delivered[frame]).toBeCloseTo(expected, 5);
		});
	});
});
