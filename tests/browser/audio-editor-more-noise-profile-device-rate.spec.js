/* SPDX-License-Identifier: AGPL-3.0-only */

import { noiseReductionCases, noiseReductionProject } from '../../native/soundscaper-tracktion/tests/noise_reduction_fixture.ts';
import { readWavePcm } from '../helpers/read-wave-pcm.ts';
import { tracktionAudioFixtureArchive } from '../helpers/tracktion-wide-rack-archive.ts';
import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseDropdown, closeDialog, disableNativeSavePicker, openExportDialog,
	readDownloadBytes, waitForProjectActivation } from './audio-editor-test-helpers.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';

test.use({ browserCoverage: false, bypassCSP: true });

test('Tracktion plays and exports a saved noise profile at a different device clock', async ({ page }) => {
	const scenario = noiseReductionCases[1];
	const { project, source, pcm, expected, end, latency } = await noiseReductionProject(scenario);
	const archive = await tracktionAudioFixtureArchive(project, [{ source, pcm }], 'Noise Reduction residue');
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/embed/en/');
	await editor.locator('[data-aup4-input]').setInputFiles(archive);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);

	const dialog = await openExportDialog(page, editor);
	await chooseDropdown(page, dialog.locator('[data-export-field="bitDepth"]'), '32-bit Float');
	await dialog.getByRole('checkbox', { name: /^Include effect tails/u }).check();
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	const link = dialog.locator('[data-export-download]');
	await expect(link).toHaveAttribute('href', /^blob:/u);
	const { channels, sampleRate } = readWavePcm(await readDownloadBytes(page, link));
	expect(sampleRate).toBe(scenario.rate);
	expect(channels).toHaveLength(expected.length);
	for (const [channel, output] of channels.entries()) {
		expect(output).toHaveLength(end);
		let maximumError = 0;
		for (const [frame, sample] of output.entries()) maximumError = Math.max(maximumError, Math.abs(sample - expected[channel][frame]));
		expect(maximumError).toBeLessThan(5e-6);
	}
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end }]);
	await closeDialog(dialog);

	const probes = [2_006, 3_792, 7_553, 9_157, 10_818];
	const heardAt = probes.map(frame => frame + latency);
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0), { timeout: 15_000 }).toBeGreaterThan(heardAt.at(-1));
	const heard = await page.evaluate(frames => frames.map(frame => globalThis.__tracktionListening.streams[0][frame]), heardAt);
	for (const [index, sample] of heard.entries()) expect(sample).toBeCloseTo(expected[0][probes[index]], 5);
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();
});
