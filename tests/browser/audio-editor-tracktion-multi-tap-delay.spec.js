/* SPDX-License-Identifier: AGPL-3.0-only */

import { readFile } from 'node:fs/promises';
import { multiTapDelayCases, multiTapDelayProject } from '../../native/soundscaper-tracktion/tests/multi_tap_delay_fixture.ts';
import { standardDelayTailSeconds } from '../../src/common/editor/first-party-effects/standard/delay-definition.ts';
import { loadStaffPadWasm } from '../../src/common/editor/staffpad/runtime.js';
import { readWavePcm } from '../helpers/read-wave-pcm.ts';
import { tracktionAudioFixtureArchive } from '../helpers/tracktion-wide-rack-archive.ts';
import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseDropdown, disableNativeSavePicker, openExportDialog, readDownloadBytes,
	waitForProjectActivation } from './audio-editor-test-helpers.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';

test('a pitched Delay rack exports the aligned StaffPad echoes and tail through Tracktion', async ({ page }) => {
	const runtime = await loadStaffPadWasm(await readFile(new URL('../../src/common/editor/staffpad/staffpad.wasm', import.meta.url)));
	const scenario = multiTapDelayCases[3];
	const { project, source, pcm, expected } = multiTapDelayProject(scenario, runtime);
	const end = source.frameCount + Math.round(standardDelayTailSeconds(scenario.params, source.sampleRate) * source.sampleRate);
	const archive = await tracktionAudioFixtureArchive(project, [{ source, pcm }], 'Pitched Delay');
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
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
	const { channels } = readWavePcm(await readDownloadBytes(page, link));
	expect(channels).toHaveLength(expected.length);
	for (const [channel, output] of channels.entries()) {
		expect(output).toHaveLength(end);
		let maximumError = 0;
		for (const [frame, sample] of output.entries()) maximumError = Math.max(maximumError, Math.abs(sample - (expected[channel][frame] ?? 0)));
		expect(maximumError).toBeLessThan(.001);
	}
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end }]);
});
