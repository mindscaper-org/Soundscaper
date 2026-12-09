/* SPDX-License-Identifier: AGPL-3.0-only */

import { rewriteScapeProjectDocument } from '../helpers/scape-archive-rewrite.js';
import { createWavFixture, expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseCommandAction, chooseExportProjectFileAction, chooseFileAction, chooseNestedCommandAction, commitInput,
	disableNativeSavePicker, downloadBytes, importFiles, registerAudioEditorHooks, waitForProjectActivation } from './audio-editor-test-helpers.js';
import { exportSamples } from './helpers/round2-audio-export.js';

registerAudioEditorHooks();

test('spectral amplification requires a gain inside its displayed bounds', async ({ page }) => {
	const editor = await bootEditor(page, '/embed/en/');
	await chooseCommandAction(page, editor, 'Generate', 'Tone');
	const tone = page.getByRole('dialog', { name: 'Tone', exact: true });
	// A short tone is enough to test the gain limits.
	await commitInput(tone.locator('[data-generator-field="durationSeconds"] input'), '0.25');
	await tone.getByRole('button', { name: 'Generate', exact: true }).click();
	await expect(tone).toBeHidden();
	await chooseCommandAction(page, editor, 'Select', 'Select all');
	await editor.getByRole('button', { name: 'Spectrogram', exact: true }).click();
	await chooseNestedCommandAction(page, editor, 'Effect', ['Spectral editing', 'Spectral box select']);
	const dialog = page.getByRole('dialog', { name: 'Spectral selection', exact: true });
	await expect(dialog).toBeVisible();
	const gain = dialog.getByRole('textbox', { name: /^Gain \(dB\)/u });
	const apply = dialog.getByRole('button', { name: 'Spectral Amplify', exact: true });
	await gain.fill('100');
	await expect(apply).toBeDisabled();
	await gain.fill('-100');
	await expect(apply).toBeDisabled();
	await gain.fill('-60');
	await expect(apply).toBeEnabled();
	await apply.click();
	await expect(dialog).toBeHidden();
});

test('Spectral Delete edits the saved time rectangle inside its exact target clip', async ({ page }) => {
	await disableNativeSavePicker(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await importFiles(editor, [createWavFixture({ name: 'Scoped dialogue.wav', frequency: 440,
		duration: 2, channelCount: 1, channelAmplitudes: [.2] })]);
	const before = await exportSamples(page, editor);
	const previousId = await editor.getAttribute('data-project-id');
	const pending = page.waitForEvent('download');
	await chooseExportProjectFileAction(page, editor);
	const download = await pending;
	const archive = await rewriteScapeProjectDocument(new Blob([await downloadBytes(download)]), project => {
		const clip = project.clips[0];
		const track = project.tracks.find(track => track.clipIds?.includes(clip.id));
		project.selection = { ...project.selection, startFrame: project.sampleRate / 2, endFrame: project.sampleRate * 1.5,
			trackIds: [track.id], clipIds: [clip.id], frequencyRange: { minimumFrequency: 0, maximumFrequency: project.sampleRate / 2 } };
	});
	await download.delete();
	const chooser = page.waitForEvent('filechooser');
	await chooseFileAction(page, editor, 'Open');
	await (await chooser).setFiles({ name: 'Scoped dialogue.sscape', mimeType: 'application/vnd.soundscaper.scape+zip',
		buffer: Buffer.from(await archive.arrayBuffer()) });
	const collision = page.getByRole('dialog', { name: 'Project already exists', exact: true });
	await collision.getByRole('button', { name: /^Open as (?:read-only )?copy$/u }).click();
	await expect.poll(() => editor.getAttribute('data-project-id')).not.toBe(previousId);
	await waitForProjectActivation(editor);

	await editor.getByRole('button', { name: 'Spectrogram', exact: true }).click();
	await chooseNestedCommandAction(page, editor, 'Effect', ['Spectral editing', 'Spectral box select']);
	const dialog = page.getByRole('dialog', { name: 'Spectral selection', exact: true });
	await dialog.getByRole('button', { name: 'Spectral Delete', exact: true }).click();
	await expect(dialog).toBeHidden();
	const after = await exportSamples(page, editor);
	const peak = (samples, start, end) => Math.max(...samples.slice(start, end).map(Math.abs));
	expect(after).toHaveLength(before.length);
	expect(peak(after, 4_800, 19_200)).toBeCloseTo(peak(before, 4_800, 19_200), 3);
	expect(peak(after, 28_800, 67_200)).toBeLessThan(0.001);
	expect(peak(after, 76_800, 91_200)).toBeCloseTo(peak(before, 76_800, 91_200), 3);
});
