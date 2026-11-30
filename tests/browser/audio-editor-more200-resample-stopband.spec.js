/* SPDX-License-Identifier: AGPL-3.0-only */
import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseCommandAction, chooseNestedCommandAction, clipByName, disableNativeSavePicker, importFiles, openClipProperties, waitForProjectActivation } from './audio-editor-test-helpers.js';
import { resampleClipFormat, expectClipSampleRate } from './audio-editor-clip-settings-test-helpers.js';
import { encodeWav } from '../../src/common/editor/wav.js';
import { exportSamples } from './helpers/round2-audio-export.js';

function amplitude(samples, frequency) {
	const selected = samples.slice(4800, 19_200); let sine = 0; let cosine = 0;
	for (const [frame, sample] of selected.entries()) {
		const phase = 2 * Math.PI * frequency * frame / 48_000;
		sine += sample * Math.sin(phase); cosine += sample * Math.cos(phase);
	}
	return 2 * Math.hypot(sine, cosine) / selected.length;
}

for (const rate of [8_000, 48_000, 384_000]) test(`File Resample to ${rate} Hz preserves its supported band without an aliased tone`, async ({ page }) => {
	const samples = Float32Array.from({ length: 48_000 }, (_, frame) => .2 * (Math.sin(2 * Math.PI * 1000 * frame / 96_000)
		+ Math.sin(2 * Math.PI * 6000 * frame / 96_000)));
	await disableNativeSavePicker(page); const editor = await bootEditor(page, '/embed/en/');
	await editor.locator('[data-aup4-input]').setInputFiles({ name: 'High rate.wav', mimeType: 'audio/wav',
		buffer: Buffer.from(encodeWav([samples], { sampleRate: 96_000, float: true })) });
	await expect(editor.locator('[data-clip-id]')).toHaveCount(1); await waitForProjectActivation(editor);
	const properties = await openClipProperties(page, editor, editor.locator('[data-clip-id]'));
	await resampleClipFormat(properties, rate); await expectClipSampleRate(properties, rate);
	const output = await exportSamples(page, editor); expect(output).toHaveLength(24_000);
	expect(amplitude(output, 1000)).toBeGreaterThan(.13);
	expect(amplitude(output, 2000)).toBeLessThan(.0001);
	if (rate >= 48_000) expect(amplitude(output, 6000)).toBeGreaterThan(.13);
	await chooseCommandAction(page, editor, 'Edit', 'Undo'); await expectClipSampleRate(properties, 96_000);
	await chooseCommandAction(page, editor, 'Edit', 'Redo'); await expectClipSampleRate(properties, rate);
});

for (const [rate, loop] of [[96_000, false], [768_000, false], [96_000, true]]) test(`Mix export filters out-of-band audio in a ${rate} Hz ${loop ? 'looped clip' : 'source'}`, async ({ page }) => {
	const samples = Float32Array.from({ length: rate }, (_, frame) => .2 * (
		Math.sin(2 * Math.PI * 1_000 * frame / rate) + Math.sin(2 * Math.PI * 35_000 * frame / rate)
		+ .5 * Math.sin(2 * Math.PI * 20_000 * frame / rate)));
	await disableNativeSavePicker(page);
	const editor = await bootEditor(page, '/embed/en/');
	await importFiles(editor, [{ name: 'High rate.wav', mimeType: 'audio/wav',
		buffer: Buffer.from(encodeWav([samples], { sampleRate: rate, float: true })) }]);
	await waitForProjectActivation(editor);
	if (loop) {
		const clip = clipByName(editor, 'High rate.wav');
		await clip.locator('.clip-header').click();
		await clip.getByRole('slider', { name: 'Looped clip length', exact: true }).press('ArrowRight');
		await expect(clip.locator('[data-loop-boundary-frame]')).toHaveCount(1);
	}
	const output = await exportSamples(page, editor);
	expect(output).toHaveLength(loop ? 96_000 : 48_000);
	for (let start = 0; start < output.length; start += 48_000) {
		const period = output.slice(start, start + 48_000);
		expect(amplitude(period, 1_000)).toBeGreaterThan(.13);
		expect(amplitude(period, 20_000)).toBeGreaterThan(.065);
		expect(amplitude(period, 13_000)).toBeLessThan(.001);
	}
});

const warpSources = [
	{ sampleRate: 96_000, marker: 72_000, upperTone: 35_000, alias: 4_500, expandedTone: 17_500 },
	{ sampleRate: 48_000, marker: 36_000, upperTone: 20_000, alias: 18_000, expandedTone: 10_000 },
];
for (const { sampleRate, marker, upperTone, alias, expandedTone } of warpSources) test(
	`A warped ${sampleRate} Hz source preserves the supported spectrum`, async ({ page }) => {
	const samples = Float32Array.from({ length: sampleRate }, (_, frame) => 0.2 * (
		Math.sin(2 * Math.PI * 1000 * frame / sampleRate) + Math.sin(2 * Math.PI * upperTone * frame / sampleRate)
		+ .5 * Math.sin(2 * Math.PI * 14_000 * frame / sampleRate)));
	await disableNativeSavePicker(page);
	const editor = await bootEditor(page, '/embed/en/');
	const name = 'ultrasonic-warp.wav';
	await importFiles(editor, [{ name, mimeType: 'audio/wav',
		buffer: Buffer.from(encodeWav([samples], { sampleRate, float: true })) }]);
	await waitForProjectActivation(editor);
	await clipByName(editor, name).locator('.clip-header').click();
	await chooseNestedCommandAction(page, editor, 'Effect', ['Pitch and tempo', 'Audio warp and transients']);
	const warp = page.getByRole('dialog', { name: 'Audio warp and transients', exact: true });
	await warp.getByRole('button', { name: 'Create identity warp map', exact: true }).click();
	await warp.getByLabel('Outer position', { exact: true }).fill('24000');
	await warp.getByLabel('Source sample', { exact: true }).fill(String(marker));
	await warp.getByRole('button', { name: 'Add marker', exact: true }).click();
	await expect(warp.getByLabel('Marker 1 source sample', { exact: true })).toHaveValue(`${marker}/1`);
	await warp.getByRole('button', { name: 'Close', exact: true }).click();
	const output = await exportSamples(page, editor);
	expect(output).toHaveLength(48_000);
	const first = output.slice(0, 24_000);
	const second = output.slice(24_000);
	expect(amplitude(first, 1_500)).toBeGreaterThan(.13);
	expect(amplitude(first, 21_000)).toBeGreaterThan(.065);
	expect(amplitude(first, alias)).toBeLessThan(.001);
	expect(amplitude(second, 500)).toBeGreaterThan(.13);
	expect(amplitude(second, 7_000)).toBeGreaterThan(.065);
	expect(amplitude(second, expandedTone)).toBeGreaterThan(.13);
});
