/* SPDX-License-Identifier: AGPL-3.0-only */

import { autoDuckProject } from '../../native/soundscaper-tracktion/tests/auto_duck_fixture.ts';
import { readWavePcm } from '../helpers/read-wave-pcm.ts';
import { tracktionAudioFixtureArchive } from '../helpers/tracktion-wide-rack-archive.ts';
import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseDropdown, closeDialog, disableNativeSavePicker, openExportDialog, readDownloadBytes,
	waitForProjectActivation } from './audio-editor-test-helpers.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';

test.use({ browserCoverage: false, bypassCSP: true });

for (const scope of ['track', 'clip']) test(`saved ${scope} Auto Duck plays and exports through Tracktion`, async ({ page }) => {
	const { project, takes, expected, frames, latency } = autoDuckProject(false, scope, scope === 'clip' ? 7_000 : 0);
	const archive = await tracktionAudioFixtureArchive(project, takes, `${scope} Auto Duck`);
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	await installTracktionListeningCapture(page, [0, 1]);
	const editor = await bootEditor(page, '/embed/en/');
	await editor.locator('[data-aup4-input]').setInputFiles(archive);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);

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
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: frames }]);
	await closeDialog(dialog);

	const probes = [7_600, 9_506, 11_301, 13_017, 15_080, 17_590];
	const heardAt = probes.map(frame => frame + latency);
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.evaluate(() => (globalThis.__tracktionListening.streams[0]?.length ?? 0) / 2)).toBeGreaterThan(heardAt.at(-1));
	const live = await page.evaluate(frames => frames.map(frame => globalThis.__tracktionListening.streams[0].slice(2 * frame, 2 * frame + 2)), heardAt);
	for (const [index, output] of live.entries()) {
		const frame = probes[index];
		for (const [channel, sample] of output.entries()) expect(sample).toBeCloseTo(expected[channel][frame], 5);
	}
});
