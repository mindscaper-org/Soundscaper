/* SPDX-License-Identifier: AGPL-3.0-only */

import { createSoundscaperProject } from '../../src/soundscaper/editor-project.ts';
import { tracktionAudioFixtureArchive } from '../helpers/tracktion-wide-rack-archive.ts';
import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, closeDialog, closeEffectsPanel, disableNativeSavePicker, openEffectsForTrack, openExportDialog,
	openRackPicker, registerAudioEditorHooks, waitForProjectActivation } from './audio-editor-test-helpers.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';

test.use({ browserCoverage: false, bypassCSP: true });

registerAudioEditorHooks();

test('ordinary browsers do not offer the native denoising processor', async ({ page }) => {
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	const panel = await openEffectsForTrack(editor, 0);
	await openRackPicker(panel, 'track');
	const picker = page.getByRole('menu', { name: 'Choose an effect', exact: true });
	await expect(picker.getByRole('menuitem', { name: 'Delay', exact: true })).toBeVisible();
	await expect(picker.getByRole('menuitem', { name: 'AI denoising (DPDFNet2)', exact: true })).toHaveCount(0);
});

test('an active desktop denoising rack reports its browser limitation and plays after bypass', async ({ page }) => {
	await disableNativeSavePicker(page);
	await installTracktionListeningCapture(page);
	await page.addInitScript(() => {
		globalThis.timelineBufferStarts = 0;
		const start = AudioBufferSourceNode.prototype.start;
		AudioBufferSourceNode.prototype.start = function (...args) {
			globalThis.timelineBufferStarts++;
			return Reflect.apply(start, this, args);
		};
	});
	const source = { id: 'voice', sampleRate: 48_000, channelCount: 1, frameCount: 12_000 };
	const project = createSoundscaperProject({ sampleRate: 48_000, sources: [source],
		tracks: [{ id: 'track', clipIds: ['voice-clip'], effects: [{ id: 'denoise', type: 'ai-denoise', enabled: true, params: {} }] }],
		clips: [{ id: 'voice-clip', sourceId: source.id, durationFrames: source.frameCount }] });
	const archive = await tracktionAudioFixtureArchive(project, [{ source: project.sources[0], pcm: [new Float32Array(source.frameCount).fill(.125)] }], 'Desktop-only rack');
	const editor = await bootEditor(page, '/embed/en/');
	await editor.locator('[data-aup4-input]').setInputFiles(archive);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	await editor.getByRole('button', { name: 'Play', exact: true }).press('Enter');
	await expect(page.getByRole('alert').filter({ hasText: 'Tracktion cannot play this project.' })).toBeVisible();
	await page.getByRole('region', { name: 'Unknown error' }).getByRole('button', { name: 'Close', exact: true }).click();
	const exportDialog = await openExportDialog(page, editor);
	await exportDialog.getByRole('button', { name: 'Export', exact: true }).click();
	await expect(page.getByRole('alert').filter({ hasText: 'Tracktion cannot render this project or audio range.' })).toBeVisible();
	await expect(exportDialog.locator('[data-export-download]')).toBeHidden();
	expect(await page.evaluate(() => globalThis.timelineBufferStarts)).toBe(0);
	await closeDialog(exportDialog);
	const panel = await openEffectsForTrack(editor, 0);
	const rack = panel.getByRole('group', { name: 'AI denoising (DPDFNet2)', exact: true });
	await rack.getByRole('button', { name: 'Disable effect', exact: true }).click();
	await expect(rack.getByRole('button', { name: 'Enable effect', exact: true })).toBeVisible();
	await closeEffectsPanel(panel);
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams
		.some(plane => plane.some(sample => sample > .08)))).toBe(true);
	const nextExport = await openExportDialog(page, editor);
	await nextExport.getByRole('button', { name: 'Export', exact: true }).click();
	await expect(nextExport.locator('[data-export-download]')).toBeVisible();
});
