/* SPDX-License-Identifier: AGPL-3.0-only */

import { createWavFixture, expect, test, longTone, monoTone, readFile } from './audio-editor-test-fixtures.js';
import {
	addRackEffect, bootEditor, chooseCommandAction, chooseNestedCommandAction, closeDialog,
	collectClientErrors, effectSourceMetadata, importFiles, openEffectsForTrack, registerAudioEditorHooks, waitForEditor,
	chooseDropdown, closeEffectsPanel, commitInput, disableNativeSavePicker, openExportDialog,
} from './audio-editor-test-helpers.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';

test.describe('de-esser and multiband compressor', () => {
	test.use({ bypassCSP: true });
	registerAudioEditorHooks();
	for (const effect of [
		{ name: 'De-esser', category: 'Noise removal and repair', parameter: 'Maximum reduction', value: '12', channels: 1 },
		{ name: 'Multiband compressor', category: 'Volume and compression', parameter: 'High threshold', value: '-36', channels: 6 },
	]) {
		test(`${effect.name} opens from the menu, applies and undoes`, async ({ page }) => {
			await observeTracktionRenders(page);
			const errors = collectClientErrors(page);
			const editor = await bootEditor(page, '/embed/en/');
			await importFiles(editor, [createWavFixture({ name: 'selection-tone.wav', frequency: 440, channelCount: effect.channels })]);
			await chooseCommandAction(page, editor, 'Select', 'Select all');
			await chooseNestedCommandAction(page, editor, 'Effect', [effect.category, effect.name]);
			const dialog = page.getByRole('dialog', { name: 'Apply effect', exact: true });
			await expect(dialog).toBeVisible();
			const control = dialog.getByRole('spinbutton', { name: effect.parameter, exact: true });
			await control.fill(effect.value);
			await control.press('Tab');
			await dialog.getByRole('button', { name: 'Apply to selection', exact: true }).click();
			await expect(dialog).toBeHidden();
			await expect.poll(async () => (await effectSourceMetadata(page)).some(source =>
				source.channelCount === effect.channels && String(source.name).toLowerCase().includes(effect.name.toLowerCase()))).toBe(true);
			expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: 38_400 }]);
			await editor.getByRole('button', { name: 'Undo', exact: true }).click();
			expect(errors).toEqual([]);
		});

		test(`${effect.name} plays through Tracktion and retains rack settings after reload`, async ({ page }) => {
			await installTracktionListeningCapture(page);
			const errors = collectClientErrors(page);
			const editor = await bootEditor(page, '/embed/en/');
			await importFiles(editor, [monoTone]);
			const panel = await openEffectsForTrack(editor, 1);
			await addRackEffect(page, panel, 'track', effect.name);
			const dialog = page.getByRole('dialog', { name: effect.name, exact: true });
			await expect(dialog).toBeVisible();
			const control = dialog.getByRole('spinbutton', { name: effect.parameter, exact: true });
			await control.fill(effect.value);
			await control.press('Tab');
			await expect(control).toHaveValue(effect.value);
			await closeDialog(dialog);
			await editor.getByRole('button', { name: 'Play', exact: true }).click();
			await expect(editor.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
			await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0)).toBeGreaterThan(4800);
			await editor.getByRole('button', { name: 'Stop', exact: true }).click();
			await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
			await page.reload();
			const restored = await waitForEditor(page);
			const restoredPanel = await openEffectsForTrack(restored, 1);
			await restoredPanel.getByRole('group', { name: effect.name, exact: true })
				.getByRole('button', { name: 'Select effect', exact: true }).click();
			await expect(page.getByRole('dialog', { name: effect.name, exact: true })
				.getByRole('spinbutton', { name: effect.parameter, exact: true })).toHaveValue(effect.value);
			expect(errors).toEqual([]);
		});

		test(`${effect.name} renders through Tracktion WASM export`, async ({ page }) => {
			await disableNativeSavePicker(page);
			await observeTracktionRenders(page);
			const errors = collectClientErrors(page);
			const editor = await bootEditor(page, '/embed/en/');
			await importFiles(editor, [monoTone]);
			const panel = await openEffectsForTrack(editor, 1);
			await addRackEffect(page, panel, 'track', effect.name);
			await closeDialog(page.getByRole('dialog', { name: effect.name, exact: true }));
			await closeEffectsPanel(panel);
			const dialog = await openExportDialog(page, editor);
			await chooseDropdown(page, dialog.locator('[data-export-field="format"]'), 'WAV');
			await dialog.getByRole('button', { name: 'Export', exact: true }).click();
			const link = dialog.locator('[data-export-download]');
			await expect(link).toBeVisible({ timeout: 20000 });
			const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
			const bytes = await readFile(await download.path());
			let offset = 12;
			while (offset + 8 < bytes.length && bytes.toString('ascii', offset, offset + 4) !== 'data') {
				const size = bytes.readUInt32LE(offset + 4);
				offset += 8 + size + (size & 1);
			}
			expect(bytes.toString('ascii', offset, offset + 4)).toBe('data');
			expect(bytes.subarray(offset + 8).some(value => value !== 0)).toBe(true);
			expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toHaveLength(1);
			expect(errors).toEqual([]);
		});
	}

	test('Multiband compressor shows Tracktion activity and changes gain on the running insert', async ({ page }) => {
		await installTracktionListeningCapture(page);
		const errors = collectClientErrors(page);
		const editor = await bootEditor(page, '/embed/en/');
		await importFiles(editor, [longTone]);
		const panel = await openEffectsForTrack(editor, 1);
		await addRackEffect(page, panel, 'track', 'Multiband compressor');
		const dialog = page.getByRole('dialog', { name: 'Multiband compressor', exact: true });
		const history = dialog.getByRole('img', { name: 'Input, output and compression history', exact: true });
		await expect(history).toBeVisible();
		for (const label of ['Input', 'Output', 'Compression']) {
			await expect(dialog.getByRole('checkbox', { name: label, exact: true })).toBeChecked();
		}
		await expect(dialog.locator('.audio-editor-audacity-layout__card')).toHaveCount(0);
		await expect(dialog.locator('[data-multiband-compressor-group="low"]')).toBeVisible();

		const threshold = dialog.getByRole('spinbutton', { name: 'Low threshold', exact: true });
		await commitInput(threshold, '-48');
		await commitInput(dialog.getByRole('spinbutton', { name: 'Low ratio', exact: true }), '20');
		await commitInput(dialog.getByRole('spinbutton', { name: 'Mid ratio', exact: true }), '1');
		await commitInput(dialog.getByRole('spinbutton', { name: 'High ratio', exact: true }), '1');
		await editor.getByRole('button', { name: 'Play', exact: true }).press('Enter');
		await expect(editor.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();

		const activity = dialog.locator('[data-dynamics-activity]');
		await expect(activity.locator('[data-dynamics-activity-input]')).not.toHaveText('—');
		await expect(activity.locator('[data-dynamics-activity-output]')).not.toHaveText('—');
		const reduction = async () => Number.parseFloat(String(await activity.locator('[data-dynamics-activity-reduction]').textContent())
			.replace(/[^\d.-]/gu, ''));
		await expect.poll(reduction).toBeLessThan(-6);
		await commitInput(threshold, '0');
		await expect.poll(reduction).toBeGreaterThan(-.5);
		expect(await page.evaluate(() => {
			const { streams, rackEdits } = globalThis.__tracktionListening;
			return { outputStreams: streams.length, threshold: rackEdits.at(-1)?.settings.lowThreshold };
		})).toEqual({ outputStreams: 1, threshold: 0 });
		await editor.getByRole('button', { name: 'Stop', exact: true }).press('Enter');
		expect(errors).toEqual([]);
	});
});
