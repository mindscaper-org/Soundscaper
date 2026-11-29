/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test, longTone, createWavFixture } from './audio-editor-test-fixtures.js';
import {
	bootEditor, clipByName, clipField, collectClientErrors, commitInput,
	chooseCommandAction, closeClipProperties, disableNativeSavePicker, importFiles, openClipProperties, openSourceMonitor,
	registerAudioEditorHooks, waitForEditor, waitForProjectActivation,
} from './audio-editor-test-helpers.js';
import { chooseClipMediaSetting, chooseClipPitchUnit, expectClipMediaSettingChecked } from './audio-editor-clip-settings-test-helpers.js';
import { exportSamples } from './helpers/round2-audio-export.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';

test.describe('Tracktion clip speed', () => {
	test.use({ browserCoverage: false, bypassCSP: true });
	test('plays and bakes a mixed-rate pitch shift above the source Nyquist through Tracktion', async ({ page }) => {
		await disableNativeSavePicker(page);
		await observeTracktionRenders(page);
		await installTracktionListeningCapture(page);
		const editor = await bootEditor(page, '/embed/en/');
		const tone = createWavFixture({ name: '12 kHz source.wav', sampleRate: 12_000,
			frequency: 4_100, duration: .8, channelCount: 1 });
		await importFiles(editor, [tone]);
		const clip = clipByName(editor, tone.name);
		const properties = await openClipProperties(page, editor, clip);
		await commitInput(clipField(properties, 'pitchCents'), '12');
		await closeClipProperties(properties);
		const end = 38_400;
		const range = { start: 0, end };
		const checkPitch = samples => {
			const amplitude = frequency => voiceAmplitude(samples, frequency, 4_800);
			expect(amplitude(8_200)).toBeGreaterThan(.12);
			expect(amplitude(3_800)).toBeLessThan(.015);
			expect(amplitude(15_800)).toBeLessThan(.015);
		};
		const delivered = await exportSamples(page, editor);
		expect(delivered).toHaveLength(end);
		expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([range]);
		checkPitch(delivered);
		await editor.getByRole('slider', { name: 'Playhead', exact: true }).press('Home');
		await editor.getByRole('button', { name: 'Play', exact: true }).click();
		await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0), { timeout: 15_000 })
			.toBeGreaterThan(31_200);
		checkPitch(await page.evaluate(() => globalThis.__tracktionListening.streams[0]));
		await expect(editor.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
		await clip.getByRole('button', { name: 'Clip menu', exact: true }).click();
		await page.locator('.audio-editor-clip-context-menu').getByRole('menuitem', { name: 'Render pitch and speed', exact: true }).click();
		await expect(clipByName(editor, `${tone.name} — Render pitch and speed`)).toBeVisible();
		expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([range, range]);
		const baked = await exportSamples(page, editor);
		expect(baked).toHaveLength(end);
		checkPitch(baked);
	});

	test('preserves voice resonances when pitching a clip and playing it at speed through Tracktion', async ({ page }) => {
		await disableNativeSavePicker(page);
		await observeTracktionRenders(page);
		await installTracktionListeningCapture(page);
		const editor = await bootEditor(page, '/embed/en/');
		const voice = harmonicVoice();
		await importFiles(editor, [voice]);
		const clip = clipByName(editor, voice.name);
		let properties = await openClipProperties(page, editor, clip);
		await commitInput(clipField(properties, 'pitchCents'), '12');
		await expectClipMediaSettingChecked(properties, 'Optimize for voice / preserve formants', false);
		await closeClipProperties(properties);
		const shifted = await exportSamples(page, editor);
		properties = await openClipProperties(page, editor, clip);
		await chooseClipMediaSetting(properties, 'Optimize for voice / preserve formants');
		await expectClipMediaSettingChecked(properties, 'Optimize for voice / preserve formants', true);
		await closeClipProperties(properties);
		const preserved = await exportSamples(page, editor);
		expect(preserved).toHaveLength(72_000);
		expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual(Array(2).fill({ start: 0, end: 72_000 }));
		expect(voiceAmplitude(shifted, 1320)).toBeGreaterThan(voiceAmplitude(shifted, 660) * 2);
		assertVoiceResonances(preserved);

		await editor.getByRole('slider', { name: 'Playhead', exact: true }).press('Home');
		await editor.getByRole('button', { name: 'Play options', exact: true }).click();
		const preservePitch = editor.getByRole('menuitem', { name: 'Preserve pitch', exact: true });
		if (await preservePitch.getAttribute('aria-checked') === 'true') await preservePitch.click();
		await editor.getByRole('slider', { name: 'Playback speed', exact: true }).fill('2');
		await page.keyboard.press('Escape');
		await editor.getByRole('button', { name: 'Play at speed', exact: true }).click();
		await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0), { timeout: 15_000 })
			.toBeGreaterThan(31_200);
		assertVoiceResonances(await page.evaluate(() => globalThis.__tracktionListening.streams[0]), 2);
	});

	for (const linked of [true, false]) test(`${linked ? 'linked' : 'independent'} clip speed plays and exports through Tracktion`, async ({ page }) => {
		await disableNativeSavePicker(page);
		await observeTracktionRenders(page);
		await installTracktionListeningCapture(page);
		const editor = await bootEditor(page, '/embed/en/');
		const tone = createWavFixture({ name: 'Clip speed.wav', frequency: 440, duration: 1.5, channelCount: 1 });
		await importFiles(editor, [tone]);
		const clip = clipByName(editor, tone.name);
		const properties = await openClipProperties(page, editor, clip);
		if (linked) {
			await commitInput(clipField(properties, 'pitchCents'), '3');
			await chooseClipMediaSetting(properties, 'Link pitch and tempo');
			await expectClipMediaSettingChecked(properties, 'Link pitch and tempo', true);
		}
		await commitInput(clipField(properties, 'speedRatio'), '150');
		await expect(clipField(properties, 'speedRatio')).toHaveValue('150');
		await closeClipProperties(properties);
		const end = 48_000;
		const checkPitch = (samples) => {
			const cycles = samples.slice(9_600, 38_400).reduce((count, value, i, window) =>
				count + Number(i > 0 && value > 0 && window[i - 1] <= 0), 0);
			expect(Math.abs(cycles / .6 - (linked ? 660 : 440))).toBeLessThan(5);
			expect(Math.max(...samples.slice(9_600, 18_000).map(Math.abs))).toBeGreaterThan(.1);
		};
		const before = await exportSamples(page, editor);
		expect(before).toHaveLength(end);
		expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end }]);
		checkPitch(before);
		await editor.getByRole('slider', { name: 'Playhead', exact: true }).press('Home');
		await editor.getByRole('button', { name: 'Play', exact: true }).click();
		await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0), { timeout: 15_000 })
			.toBeGreaterThan(38_400);
		checkPitch(await page.evaluate(() => globalThis.__tracktionListening.streams[0]));
		await expect(editor.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
		await clip.getByRole('button', { name: 'Clip menu', exact: true }).click();
		await page.locator('.audio-editor-clip-context-menu').getByRole('menuitem', { name: 'Render pitch and speed', exact: true }).click();
		await expect(clipByName(editor, `${tone.name} — Render pitch and speed`)).toBeVisible();
		expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end }, { start: 0, end }]);
		const baked = await exportSamples(page, editor);
		expect(baked).toHaveLength(end);
		expect(Math.max(...baked.map((value, frame) => Math.abs(value - before[frame])))).toBeLessThan(.0001);
	});
});

function harmonicVoice() {
	const wave = createWavFixture({ name: 'Harmonic voice.wav', frequency: 110, duration: 1.5, channelCount: 1 });
	const weights = Array.from({ length: 20 }, (_, i) => {
		const f = 110 * (i + 1);
		return .12 * Math.exp(-(((f - 660) / 145) ** 2)) + .08 * Math.exp(-(((f - 1540) / 195) ** 2)) + .09 / (1 + i);
	});
	for (let frame = 0; frame < 72_000; ++frame) {
		const phase = 2 * Math.PI * 110 * frame / 48_000;
		const sample = weights.reduce((sum, weight, i) => sum + weight * Math.sin((i + 1) * phase), 0);
		wave.buffer.writeInt16LE(Math.round(sample * 32_767), 44 + frame * 2);
	}
	return wave;
}

function voiceAmplitude(samples, frequency, frames = 19_200) {
	let sine = 0;
	let cosine = 0;
	for (let frame = 12_000; frame < 12_000 + frames; ++frame) {
		const phase = 2 * Math.PI * frequency * frame / 48_000;
		sine += samples[frame] * Math.sin(phase);
		cosine += samples[frame] * Math.cos(phase);
	}
	return 2 * Math.hypot(sine, cosine) / frames;
}

function assertVoiceResonances(samples, rate = 1) {
	const amplitude = frequency => voiceAmplitude(samples, frequency * rate);
	expect(amplitude(220)).toBeGreaterThan(Math.max(.001, amplitude(110) * 3));
	expect(amplitude(660)).toBeGreaterThan(amplitude(1320) * 2);
	expect(amplitude(1540)).toBeGreaterThan(amplitude(3080) * 2);
}

test.describe('clip properties pitch and normalization', () => {
	registerAudioEditorHooks();
	test.use({ viewport: { width: 1440, height: 1000 } });

	test('linked controls follow sample playback rate and retain the independent pitch when unlinked', async ({ page }) => {
		const errors = collectClientErrors(page);
		let editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
		await importFiles(editor, [longTone]);
		let panel = await openClipProperties(page, editor, clipByName(editor, longTone.name));

		await commitInput(clipField(panel, 'pitchCents'), '3');
		await commitInput(clipField(panel, 'speedRatio'), '150');
		await chooseClipMediaSetting(panel, 'Link pitch and tempo');
		await expectClipMediaSettingChecked(panel, 'Link pitch and tempo', true);
		await expect(clipField(panel, 'pitchCents')).toHaveValue('7.02');
		await commitInput(clipField(panel, 'speedRatio'), '400');
		await expect(clipField(panel, 'pitchCents')).toHaveValue('24');
		await commitInput(clipField(panel, 'pitchCents'), '12');
		await expect(clipField(panel, 'speedRatio')).toHaveValue('200');
		await chooseClipPitchUnit(panel, 'Percent change');
		await expect(clipField(panel, 'pitchCents')).toHaveValue('100');
		await commitInput(clipField(panel, 'pitchCents'), '-50');
		await expect(clipField(panel, 'speedRatio')).toHaveValue('50');
		const source = await openSourceMonitor(page, editor);
		await source.getByRole('button', { name: 'Play', exact: true }).click();
		await expect(source.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
		await source.getByRole('button', { name: 'Stop', exact: true }).click();
		await chooseClipMediaSetting(panel, 'Link pitch and tempo');
		await chooseClipPitchUnit(panel, 'Semitones (half-steps)');
		await expect(clipField(panel, 'pitchCents')).toHaveValue('3');
		await expect(clipField(panel, 'speedRatio')).toHaveValue('50');
		await expect(panel.getByRole('alert')).toHaveCount(0);
		const previousProjectId = await editor.getAttribute('data-project-id');
		await chooseCommandAction(page, editor, 'File', 'New');
		await expect(editor).not.toHaveAttribute('data-project-id', previousProjectId);
		await waitForProjectActivation(editor);
		await expect(editor).toHaveAttribute('data-clip-count', '0');
		await importFiles(editor, [longTone]);
		panel = await openClipProperties(page, editor, clipByName(editor, longTone.name));
		await test.step('neutral percent fields preserve the unchanged clip', async () => {
			await chooseClipPitchUnit(panel, 'Percent change');
			for (const [field, neutral] of [['pitchCents', '0'], ['speedRatio', '100']]) {
				await expect(clipField(panel, field)).toHaveValue(neutral);
			}
			await expect(clipByName(editor, longTone.name).getByRole('button', { name: 'Clip speed', exact: true })).toHaveCount(0);
			await chooseClipPitchUnit(panel, 'Semitones (half-steps)');
		});

		await test.step('neutral linked playback retains render admission and durable independent pitch', async () => {
			await commitInput(clipField(panel, 'pitchCents'), '3');
			await chooseClipMediaSetting(panel, 'Link pitch and tempo');
			await expect(clipField(panel, 'pitchCents')).toHaveValue('0');
			await expect(panel.locator('[data-clip-properties-action="render-pitch-speed"]')).toBeDisabled();
			await clipByName(editor, longTone.name).click({ button: 'right', position: { x: 32, y: 10 } });
			await expect(page.locator('.audio-editor-clip-context-menu')
				.getByRole('menuitem', { name: 'Render pitch and speed', exact: true })).toHaveAttribute('aria-disabled', 'true');
			await page.keyboard.press('Escape');
			await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
			await page.reload();
			editor = await waitForEditor(page);
			panel = await openClipProperties(page, editor, clipByName(editor, longTone.name));
			await expectClipMediaSettingChecked(panel, 'Link pitch and tempo', true);
			await expect(clipField(panel, 'pitchCents')).toHaveValue('0');
			await chooseClipMediaSetting(panel, 'Link pitch and tempo');
			await expect(clipField(panel, 'pitchCents')).toHaveValue('3');
		});

		expect(errors).toEqual([]);
	});

	test('clip speeds below one percent retain the native value through reload', async ({ page }) => {
		const errors = collectClientErrors(page);
		let editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
		const recording = createWavFixture({ name: 'slow-clip.wav', frequency: 220, duration: 0.02, channelCount: 1 });
		await importFiles(editor, [recording]);
		let panel = await openClipProperties(page, editor, clipByName(editor, recording.name));
		await chooseClipMediaSetting(panel, 'Link pitch and tempo');
		for (const percent of ['0.5', '0.1']) {
			await commitInput(clipField(panel, 'speedRatio'), percent);
			await expect(clipField(panel, 'speedRatio')).toHaveValue(percent);
		}
		await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
		await page.reload();
		editor = await waitForEditor(page);
		panel = await openClipProperties(page, editor, clipByName(editor, recording.name));
		await expect(clipField(panel, 'speedRatio')).toHaveValue('0.1');
		expect(errors).toEqual([]);
	});

	test('Media settings keeps its gain dialog and normalization actions share a section', async ({ page }) => {
		const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
		await importFiles(editor, [longTone]);
		const panel = await openClipProperties(page, editor, clipByName(editor, longTone.name));
		await expect(panel.getByRole('textbox', { name: 'Clip gain (dB)', exact: true })).toHaveCount(0);
		await chooseClipMediaSetting(panel, 'Clip gain (dB)');
		let gainDialog = page.getByRole('dialog', { name: 'Clip gain (dB)', exact: true });
		await gainDialog.getByRole('textbox', { name: 'Clip gain (dB)', exact: true }).fill('-6');
		await gainDialog.getByRole('button', { name: 'Apply', exact: true }).click();
		await expect(gainDialog).toBeHidden();
		await chooseClipMediaSetting(panel, 'Clip gain (dB)');
		gainDialog = page.getByRole('dialog', { name: 'Clip gain (dB)', exact: true });
		await expect(gainDialog.getByRole('textbox', { name: 'Clip gain (dB)', exact: true })).toHaveValue('-6');
		await gainDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
		const normalization = panel.locator('[data-group="normalize"]');
		const peak = await normalization.getByRole('button', { name: '−1 dBFS', exact: true }).boundingBox();
		const loudness = await normalization.getByRole('button', { name: '−14 LUFS', exact: true }).boundingBox();
		expect(peak).not.toBeNull(); expect(loudness).not.toBeNull();
		expect(loudness.y).toBeCloseTo(peak.y, 0);
		expect(loudness.x).toBeGreaterThanOrEqual(peak.x + peak.width);
	});
});
