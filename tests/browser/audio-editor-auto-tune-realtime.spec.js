/* SPDX-License-Identifier: AGPL-3.0-only */

import { createWavFixture, expect, test } from './audio-editor-test-fixtures.js';
import { inspectWavBlobPcm, streamWavBlobPcm } from '../../src/common/editor/wav-import.js';
import {
	addRackEffect, bootEditor, chooseDropdown, closeDialog, closeEffectsPanel, collectClientErrors, commitInput,
	disableNativeSavePicker, importFiles, openEffectsForTrack, openExportDialog, readDownloadBytes, registerAudioEditorHooks, waitForEditor,
} from './audio-editor-test-helpers.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';

async function observeAutoTune(page) {
	await installTracktionListeningCapture(page);
	await page.addInitScript(() => {
		globalThis.__legacyPitchCorrectionNodes = 0;
		const NativeNode = globalThis.AudioWorkletNode;
		globalThis.AudioWorkletNode = new Proxy(NativeNode, {
			construct(Constructor, args) {
				if (args[1] === 'kw-auto-tune') globalThis.__legacyPitchCorrectionNodes++;
				return Reflect.construct(Constructor, args);
			},
		});
	});
}

async function outputPitch(page) {
	return page.evaluate(() => {
		const pcm = globalThis.__tracktionListening.streams[0]?.slice(-8_192);
		if (pcm?.length !== 8_192) return 0;
		const crossings = [];
		for (let frame = 1; frame < pcm.length; frame++) {
			if (pcm[frame - 1] <= 0 && pcm[frame] > 0) crossings.push(frame - 1 - pcm[frame - 1] / (pcm[frame] - pcm[frame - 1]));
		}
		return crossings.length < 20 ? 0 : (crossings.length - 1) * 48_000 / (crossings.at(-1) - crossings[0]);
	});
}

test.use({ browserCoverage: false, bypassCSP: true });

test.describe('Automatic pitch correction realtime rack', () => {
	registerAudioEditorHooks();

	test('offline WAV export retains corrected pitch and trims the rack delay', async ({ page }) => {
		await disableNativeSavePicker(page);
		await observeTracktionRenders(page);
		const errors = collectClientErrors(page);
		const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
		await importFiles(editor, [createWavFixture({ name: 'export-voice.wav', frequency: 450, duration: 1, sampleRate: 48000 })]);
		const panel = await openEffectsForTrack(editor, 1);
		await addRackEffect(page, panel, 'track', 'Automatic pitch correction');
		const settings = page.getByRole('dialog', { name: 'Automatic pitch correction', exact: true });
		await commitInput(settings.getByRole('spinbutton', { name: 'Retune speed', exact: true }), '0');
		await closeDialog(settings);
		await closeEffectsPanel(panel);
		const dialog = await openExportDialog(page, editor);
		await chooseDropdown(page, dialog.locator('[data-export-field="format"]'), 'WAV');
		await dialog.getByRole('button', { name: 'Export', exact: true }).click();
		const download = dialog.locator('[data-export-download]');
		await expect(download).toBeVisible({ timeout: 20000 });
		const wav = new Blob([await readDownloadBytes(page, download)]);
		const metadata = await inspectWavBlobPcm(wav);
		expect(metadata.frameCount).toBe(48000);
		expect(metadata.sampleRate).toBe(48000);
		expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: 48_000 }]);
		const samples = [];
		await streamWavBlobPcm(wav, { onChunk: channels => { samples.push(...channels[0]); } });
		const crossings = [];
		for (let frame = 12000; frame < 36000; frame++) {
			if (samples[frame - 1] <= 0 && samples[frame] > 0) crossings.push(frame - 1 - samples[frame - 1] / (samples[frame] - samples[frame - 1]));
		}
		expect(crossings.length).toBeGreaterThan(100);
		const pitch = (crossings.length - 1) * 48000 / (crossings.at(-1) - crossings[0]);
		expect(Math.abs(pitch - 440)).toBeLessThan(1);
		expect(errors).toEqual([]);
	});

	test('corrects live audio, updates its Tracktion insert, and restores the saved rack', async ({ page }) => {
		await observeAutoTune(page);
		const errors = collectClientErrors(page);
		let editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
		await importFiles(editor, [createWavFixture({ name: 'live-voice.wav', frequency: 450, duration: 25, sampleRate: 48000 })]);
		let panel = await openEffectsForTrack(editor, 1);
		await addRackEffect(page, panel, 'track', 'Automatic pitch correction');
		let dialog = page.getByRole('dialog', { name: 'Automatic pitch correction', exact: true });
		await commitInput(dialog.getByRole('spinbutton', { name: 'Retune speed', exact: true }), '0');
		await closeDialog(dialog);
		await editor.getByRole('button', { name: 'Play', exact: true }).click();
		await expect(editor.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
		await expect.poll(async () => Math.abs(await outputPitch(page) - 440)).toBeLessThan(1);
		expect(await page.evaluate(() => globalThis.__tracktionListening.streams.length)).toBe(1);
		await panel.locator('[data-effect-rack]').getByRole('group', { name: 'Automatic pitch correction', exact: true })
			.getByRole('button', { name: 'Select effect', exact: true }).click();
		dialog = page.getByRole('dialog', { name: 'Automatic pitch correction', exact: true });
		await chooseDropdown(page, dialog.getByRole('group', { name: 'Key', exact: true }), 'A');
		await chooseDropdown(page, dialog.getByRole('group', { name: 'Scale', exact: true }), 'Natural minor');
		await commitInput(dialog.getByRole('spinbutton', { name: 'Correction amount', exact: true }), '50');
		await expect.poll(async () => Math.abs(await outputPitch(page) - Math.sqrt(450 * 440))).toBeLessThan(1);
		await commitInput(dialog.getByRole('spinbutton', { name: 'Mix', exact: true }), '0');
		await expect.poll(async () => Math.abs(await outputPitch(page) - 450)).toBeLessThan(1);
		expect(await page.evaluate(() => globalThis.__tracktionListening.streams.length)).toBe(1);
		expect(await page.evaluate(() => globalThis.__tracktionListening.rackEdits.some(
			({ effectType, settings }) => effectType === 'auto-tune' && settings.amount === 50 && settings.mix === 0,
		))).toBe(true);
		expect(await page.evaluate(() => globalThis.__legacyPitchCorrectionNodes)).toBe(0);
		await expect(editor.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
		await closeDialog(dialog);
		await editor.locator('[data-transport="stop"] button').click();
		await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved', { timeout: 10000 });
		await page.reload();
		editor = await waitForEditor(page);
		panel = await openEffectsForTrack(editor, 1);
		await panel.locator('[data-effect-rack]').getByRole('group', { name: 'Automatic pitch correction', exact: true })
			.getByRole('button', { name: 'Select effect', exact: true }).click();
		dialog = page.getByRole('dialog', { name: 'Automatic pitch correction', exact: true });
		await expect(dialog.getByRole('spinbutton', { name: 'Correction amount', exact: true })).toHaveValue('50');
		await expect(dialog.getByRole('spinbutton', { name: 'Mix', exact: true })).toHaveValue('0');
		await expect(dialog.getByRole('group', { name: 'Scale', exact: true }).getByRole('button')).toContainText('Natural minor');
		await closeDialog(dialog);
		expect(errors).toEqual([]);
	});
});
