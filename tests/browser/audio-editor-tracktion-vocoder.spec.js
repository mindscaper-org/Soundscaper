/* SPDX-License-Identifier: AGPL-3.0-only */

import { vocoderCases, vocoderProject } from '../../native/soundscaper-tracktion/tests/vocoder_fixture.ts';
import { createSoundscaperProject } from '../../src/soundscaper/editor-project.ts';
import { readWavePcm } from '../helpers/read-wave-pcm.ts';
import { tracktionAudioFixtureArchive } from '../helpers/tracktion-wide-rack-archive.ts';
import { expect, test } from './audio-editor-test-fixtures.js';
import { addRackEffect, bootEditor, chooseDropdown, closeDialog, commitInput, disableNativeSavePicker,
	openEffectsForTrack, openExportDialog, readDownloadBytes, waitForProjectActivation } from './audio-editor-test-helpers.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';

test.use({ browserCoverage: false, bypassCSP: true });

test('the Vocoder rack controls reach Tracktion playback and export', async ({ page }) => {
	const scenario = vocoderCases[1];
	const { project, source, pcm, expected } = vocoderProject(scenario);
	const dry = createSoundscaperProject({ ...project, tracks: project.tracks.map(track => ({ ...track, effects: [] })) });
	const archive = await tracktionAudioFixtureArchive(dry, [{ source, pcm }], 'Vocoder reference');
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	await installTracktionListeningCapture(page, [0, 1]);
	const editor = await bootEditor(page, '/embed/en/');
	await editor.locator('[data-aup4-input]').setInputFiles(archive);
	await expect(editor).toHaveAttribute('data-project-id', dry.id);
	await waitForProjectActivation(editor);
	const panel = await openEffectsForTrack(editor, 0);
	await addRackEffect(page, panel, 'track', 'Vocoder');
	const settings = page.getByRole('dialog', { name: 'Vocoder', exact: true });
	await commitInput(settings.getByRole('spinbutton', { name: 'Audio carrier level', exact: true }), String(scenario.params.carrierLevel));
	await settings.getByRole('button', { name: 'More options', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Advanced settings', exact: true }).click();
	await commitInput(settings.getByRole('spinbutton', { name: 'Output gain', exact: true }), String(scenario.params.outputGain));
	await closeDialog(settings);

	const probes = [2_137, 4_509, 8_477, 10_999];
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.evaluate(() => (globalThis.__tracktionListening.streams[0]?.length ?? 0) / 2)).toBeGreaterThan(probes.at(-1));
	const heard = await page.evaluate(frames => frames.map(frame => globalThis.__tracktionListening.streams[0].slice(2 * frame, 2 * frame + 2)), probes);
	for (const [index, output] of heard.entries()) for (const [channel, sample] of output.entries()) {
		expect(sample).toBeCloseTo(expected[channel][probes[index]], 5);
	}
	const stop = editor.getByRole('button', { name: 'Stop', exact: true });
	if (await stop.isEnabled()) await stop.click();

	const dialog = await openExportDialog(page, editor);
	await chooseDropdown(page, dialog.locator('[data-export-field="bitDepth"]'), '32-bit Float');
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	const link = dialog.locator('[data-export-download]');
	await expect(link).toHaveAttribute('href', /^blob:/u);
	const { channels } = readWavePcm(await readDownloadBytes(page, link));
	expect(channels).toHaveLength(expected.length);
	for (const [channel, output] of channels.entries()) {
		const reference = expected[channel];
		expect(output).toHaveLength(reference.length);
		let maximumError = 0;
		for (const [frame, sample] of output.entries()) maximumError = Math.max(maximumError, Math.abs(sample - reference[frame]));
		expect(maximumError).toBeLessThan(2e-6);
	}
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: source.frameCount }]);
});
