/* SPDX-License-Identifier: AGPL-3.0-only */
import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseCommandAction, clipByName, disableNativeSavePicker, importFiles, openClipProperties, waitForProjectActivation } from './audio-editor-test-helpers.js';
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
