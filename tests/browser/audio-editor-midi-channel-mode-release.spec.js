/* SPDX-License-Identifier: AGPL-3.0-only */
import { expect, test } from './audio-editor-test-fixtures.js';
import { selectMidiOption } from './audio-editor-midi-controls.js';
import { bootEditor, chooseNestedCommandAction, disableNativeSavePicker, openExportDialog, readDownloadBytes } from './audio-editor-test-helpers.js';
import { readWavePcm } from '../helpers/read-wave-pcm.ts';
import { exportSamples } from './helpers/round2-audio-export.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';

test.use({ bypassCSP: true });

test('the existing editor follows imported pitch-bend sensitivity in playback and WAV export', async ({ page }) => {
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/embed/en/');
	const track = [0, 0xb0, 101, 0, 0, 0xb0, 100, 0, 0, 0xb0, 6, 12, 0, 0x90, 69, 100,
		96, 0xe0, 127, 127, 0x82, 0x20, 0xb0, 6, 0, 0x84, 0x20, 0x80, 69, 0, 64, 0xff, 0x2f, 0];
	const buffer = Buffer.from([77, 84, 104, 100, 0, 0, 0, 6, 0, 0, 0, 1, 1, 224,
		77, 84, 114, 107, 0, 0, 0, track.length, ...track]);
	await editor.locator('[data-import-input]').setInputFiles({ name: 'bend-range.mid', mimeType: 'audio/midi', buffer });
	await expect(editor).toHaveAttribute('data-clip-count', '1');
	const samples = await exportSamples(page, editor);
	checkPitch(samples, 7_200, 880);
	checkPitch(samples, 26_400, 440);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: samples.length }]);

	const playhead = editor.getByRole('slider', { name: 'Playhead', exact: true });
	await playhead.press('Home');
	await playhead.press('Shift+ArrowRight');
	await playhead.press('Shift+ArrowRight');
	await expect(playhead).toHaveAttribute('aria-valuenow', '9600');
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0), { timeout: 12_000 })
		.toBeGreaterThan(24_000);
	const playback = await page.evaluate(() => globalThis.__tracktionListening.streams[0].slice(0, 24_000));
	checkPitch(playback, 1_200, 880);
	checkPitch(playback, 16_800, 440);
});

test('the existing editor plays the latest Mono key, resumes a held key, and restores Poly chords through Tracktion', async ({ page }) => {
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/embed/en/');
	const track = [0, 0xb0, 126, 1, 0, 0x90, 57, 100,
		0x81, 0x48, 0x90, 69, 100, 0x81, 0x48, 0x80, 69, 0, 0x81, 0x48, 0x80, 57, 0,
		80, 0xb0, 127, 0, 0, 0x90, 57, 100, 60, 0x90, 69, 100,
		0x81, 0x48, 0x80, 57, 0, 0, 0x80, 69, 0, 20, 0xff, 0x2f, 0];
	const buffer = Buffer.from([77, 84, 104, 100, 0, 0, 0, 6, 0, 0, 0, 1, 1, 224,
		77, 84, 114, 107, 0, 0, 0, track.length, ...track]);
	await editor.locator('[data-import-input]').setInputFiles({ name: 'mono-poly.mid', mimeType: 'audio/midi', buffer });
	await expect(editor).toHaveAttribute('data-clip-count', '1');
	const samples = await exportSamples(page, editor);
	checkMonoAndPoly(samples);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: samples.length }]);
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0), { timeout: 12_000 })
		.toBeGreaterThanOrEqual(43_200);
	checkMonoAndPoly(await page.evaluate(() => globalThis.__tracktionListening.streams[0].slice(0, 43_200)));
});

test('extending a MIDI key retains Omni-off release in native PCM export', async ({ page }) => {
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/embed/en/');
	const track = [0, 0x90, 60, 100, 0x83, 0x60, 0xb0, 124, 0, 0x8b, 0x20, 0x80, 60, 0, 0, 0xff, 0x2f, 0];
	const buffer = Buffer.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 1, 0xe0,
		0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, track.length, ...track]);
	await editor.locator('[data-import-input]').setInputFiles({ name: 'omni-off.mid', mimeType: 'audio/midi', buffer });
	await expect(editor).toHaveAttribute('data-clip-count', '1');
	await chooseNestedCommandAction(page, editor, 'Window', ['Piano roll (beta)']);
	const notes = editor.getByRole('group', { name: 'Note editor', exact: true });
	await selectMidiOption(page, notes.getByRole('combobox', { name: 'Selected note', exact: true }), 1);
	const duration = notes.getByRole('spinbutton', { name: 'Note duration (seconds)', exact: true });
	await expect(duration).toHaveValue('0.5');
	await duration.fill('2');
	await duration.press('Tab');
	const samples = await exportSamples(page, editor);
	expect(samples.slice(4800, 9600).some(value => Math.abs(value) > 0.02)).toBe(true);
	const peak = samples.slice(30_000, 40_000).reduce((maximum, value) => Math.max(maximum, Math.abs(value)), 0);
	expect(peak).toBeLessThan(0.0001);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: samples.length }]);
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0), { timeout: 12_000 })
		.toBeGreaterThan(40_000);
	const playback = await page.evaluate(() => globalThis.__tracktionListening.streams[0].slice(4_800, 40_000));
	expect(playback.slice(0, 4_800).some(value => Math.abs(value) > .02)).toBe(true);
	expect(playback.slice(30_000 - 4_800).every(value => Math.abs(value) < .0001)).toBe(true);
});


// Same-tick release and late-pedal variants retain exact synthesized silence through controller/store/Scape in audio-editor-midi-conductor-channel-custody.test.ts.


test('imported MIDI channel pan reaches stereo WAV delivery through the built-in instrument', async ({ page }) => {
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	await installTracktionListeningCapture(page, 1);
	const editor = await bootEditor(page, '/embed/en/');
	const track = [0, 0xb0, 10, 127, 0, 0x90, 69, 100, 0x87, 0x40, 0x80, 69, 0, 0, 0xff, 0x2f, 0];
	const buffer = Buffer.from([77, 84, 104, 100, 0, 0, 0, 6, 0, 0, 0, 1, 1, 224, 77, 84, 114, 107, 0, 0, 0, track.length, ...track]);
	await editor.locator('[data-import-input]').setInputFiles({ name: 'right-panned.mid', mimeType: 'audio/midi', buffer });
	await expect(editor).toHaveAttribute('data-clip-count', '1');
	const dialog = await openExportDialog(page, editor);
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	const link = dialog.locator('[data-export-download]');
	await expect(link).toBeVisible({ timeout: 20_000 });
	const decoded = readWavePcm(await readDownloadBytes(page, link));
	expect(decoded.channels).toHaveLength(2);
	expect(decoded.channels[0].every(value => Math.abs(value) < .0001)).toBe(true);
	expect(decoded.channels[1].some(value => Math.abs(value) > .02)).toBe(true);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: decoded.channels[0].length }]);
	await dialog.getByRole('button', { name: 'Close', exact: true }).click();
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.evaluate(() =>
		globalThis.__tracktionListening.streams[0]?.some(value => Math.abs(value) > .02) ?? false), { timeout: 12_000 }).toBe(true);
});

test('imported sostenuto retains released notes until pedal-up in built-in audio export', async ({ page }) => {
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	const editor = await bootEditor(page, '/embed/en/');
	const track = [0, 0x90, 69, 100, 120, 0xb0, 66, 127, 120, 0x80, 69, 0,
		0x83, 0x60, 0xb0, 66, 0, 0x81, 0x70, 0xff, 0x2f, 0];
	const buffer = Buffer.from([77, 84, 104, 100, 0, 0, 0, 6, 0, 0, 0, 1, 1, 224, 77, 84, 114, 107, 0, 0, 0, track.length, ...track]);
	await editor.locator('[data-import-input]').setInputFiles({ name: 'sostenuto.mid', mimeType: 'audio/midi', buffer });
	await expect(editor).toHaveAttribute('data-clip-count', '1');
	const samples = await exportSamples(page, editor);
	expect(samples.slice(18_000, 24_000).some(value => Math.abs(value) > .02)).toBe(true);
	expect(samples.slice(40_000, 44_000).every(value => Math.abs(value) < .0001)).toBe(true);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: samples.length }]);
});

function checkMonoAndPoly(samples) {
	for (const [start, low, high] of [[2_400, true, false], [12_000, false, true], [22_000, true, false], [40_800, true, true]]) {
		for (const [frequency, audible] of [[220, low], [440, high]]) {
			let real = 0, imaginary = 0;
			const window = samples.slice(start, start + 2_400);
			for (const [index, sample] of window.entries()) {
				const phase = 2 * Math.PI * frequency * index / 48_000;
				real += sample * Math.cos(phase);
				imaginary += sample * Math.sin(phase);
			}
			const magnitude = 2 * Math.hypot(real, imaginary) / window.length;
			if (audible) expect(magnitude).toBeGreaterThan(.02);
			else expect(magnitude).toBeLessThan(.003);
		}
	}
}

function checkPitch(samples, start, expectedHz) {
	const length = 4_800;
	const window = samples.slice(start, start + length);
	expect(window).toHaveLength(length);
	expect(window.some(sample => Math.abs(sample) > .025)).toBe(true);
	const cycles = window.filter((sample, index) => index > 0 && sample > 0 && window[index - 1] <= 0).length;
	expect(Math.abs(cycles - expectedHz * length / 48_000)).toBeLessThanOrEqual(1);
}
