/* SPDX-License-Identifier: AGPL-3.0-only */

import { createWavFixture, expect, test } from './audio-editor-test-fixtures.js';
import { addRackEffect, bootEditor, chooseCommandAction, chooseNestedCommandAction, closeDialog, commitInput,
	disableNativeSavePicker, importFiles, openEffectsForTrack } from './audio-editor-test-helpers.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';
import { exportSamples } from './helpers/round2-audio-export.js';

test('Classic Filters applies the exact supported cutoff near Nyquist', async ({ page }) => {
	await disableNativeSavePicker(page);
	const editor = await bootEditor(page, '/embed/en/');
	await importFiles(editor, [createWavFixture({ name: 'supported 23999 Hz recording.wav', sampleRate: 48_000,
		frequency: 23_999, duration: 4, channelCount: 2, channelAmplitudes: [.5, .5] })]);
	await chooseCommandAction(page, editor, 'Select', 'Select all');
	await chooseNestedCommandAction(page, editor, 'Effect', ['Legacy effects', 'Classic Filters']);
	const dialog = page.getByRole('dialog', { name: 'Apply effect', exact: true });
	await commitInput(dialog.getByRole('spinbutton', { name: 'Cutoff frequency (Hz)', exact: true }), '23999');
	await expect(dialog.getByRole('spinbutton', { name: 'Cutoff frequency (Hz)', exact: true })).toHaveValue('23999');
	await dialog.getByRole('button', { name: 'Apply to selection', exact: true }).click();
	await expect(dialog).toBeHidden();
	const samples = await exportSamples(page, editor);
	expectCutoff(samples);
});

test('Classic Filters rack exports the supported cutoff near Nyquist through Tracktion', async ({ page }) => {
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	const editor = await bootEditor(page, '/embed/en/');
	await importFiles(editor, [createWavFixture({ name: 'supported 23999 Hz rack recording.wav', sampleRate: 48_000,
		frequency: 23_999, duration: 4, channelCount: 2, channelAmplitudes: [.5, .5] })]);
	const panel = await openEffectsForTrack(editor, 1);
	await addRackEffect(page, panel, 'track', 'Classic Filters');
	const dialog = page.getByRole('dialog', { name: 'Classic Filters', exact: true });
	await commitInput(dialog.getByRole('spinbutton', { name: 'Cutoff frequency (Hz)', exact: true }), '23999');
	await closeDialog(dialog);
	const samples = await exportSamples(page, editor);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: samples.length }]);
	expectCutoff(samples);
});

function expectCutoff(samples) {
	const body = samples.slice(96_000, 192_000);
	const rms = Math.sqrt(body.reduce((power, sample) => power + sample ** 2, 0) / body.length);
	expect(rms).toBeCloseTo(.25, 3);
}

test.describe('Tracktion cutoff control', () => {
	test.use({ browserCoverage: false, bypassCSP: true });

	test('Classic Filters changes cutoff on the playing Tracktion insert', async ({ page }) => {
		await page.setViewportSize({ width: 1100, height: 700 });
		await installTracktionListeningCapture(page);
		const editor = await bootEditor(page, '/en/', { showProjectBin: false });
		await importFiles(editor, [createWavFixture({ name: 'Live cutoff programme.wav', sampleRate: 48_000,
			frequency: 1000, duration: 12, channelCount: 2, channelAmplitudes: [.25, .25] })]);
		const panel = await openEffectsForTrack(editor, 1);
		await addRackEffect(page, panel, 'track', 'Classic Filters');
		const dialog = page.getByRole('dialog', { name: 'Classic Filters', exact: true });
		const cutoff = dialog.getByRole('spinbutton', { name: 'Cutoff frequency (Hz)', exact: true });
		await commitInput(cutoff, '400');
		await editor.getByRole('button', { name: 'Play', exact: true }).press('Enter');
		const peak = () => page.evaluate(() => Math.max(0, ...(globalThis.__tracktionListening.streams[0]?.slice(-2048) ?? []).map(Math.abs)));
		await expect.poll(peak).toBeCloseTo(.25 * 400 / Math.hypot(400, 1000), 2);
		await commitInput(cutoff, '2400');
		await expect.poll(peak).toBeCloseTo(.25 * 2400 / Math.hypot(2400, 1000), 2);
		expect(await page.evaluate(() => {
			const { rackEdits, streams } = globalThis.__tracktionListening;
			return { cutoff: rackEdits.at(-1)?.settings.cutoffHz, outputStreams: streams.length };
		})).toEqual({ cutoff: 2400, outputStreams: 1 });
		await editor.getByRole('button', { name: 'Stop', exact: true }).press('Enter');
	});
});
