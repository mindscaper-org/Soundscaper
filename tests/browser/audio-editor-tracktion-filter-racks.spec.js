/* SPDX-License-Identifier: AGPL-3.0-only */

import { createStandardFilterProcessor } from '../../src/common/editor/first-party-effects/standard/filters-dsp.ts';
import { readWavePcm } from '../helpers/read-wave-pcm.ts';
import { createWavFixture, expect, test } from './audio-editor-test-fixtures.js';
import { addRackEffect, bootEditor, chooseCommandAction, chooseDropdown, closeDialog, commitInput, disableNativeSavePicker,
	importFiles, openEffectsForTrack } from './audio-editor-test-helpers.js';
import { exportSamples } from './helpers/round2-audio-export.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';

test.use({ browserCoverage: false, bypassCSP: true });

const filters = [
	{ name: 'Low-pass filter', type: 'lowpass-filter', params: { frequency: 700, rolloff: 6 } },
	{ name: 'High-pass filter', type: 'highpass-filter', params: { frequency: 700, rolloff: 48 } },
	{ name: 'Notch filter', type: 'notch-filter', group: true, params: { frequency: 940, q: 3 } },
	{ name: 'Shelf filter', type: 'shelf-filter', scope: 'master', params: { frequency: 700, gain: -12, filterType: 'high' } },
];

for (const { name, type, params, group, scope = 'track' } of filters) test(`${name} rack plays and exports through Tracktion`, async ({ page }) => {
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/embed/en/');
	const fixture = createWavFixture({ name: 'Filter reference.wav', sampleRate: 48_000,
		frequency: 1000, duration: 2, channelCount: 2, channelAmplitudes: [.4, .2] });
	// Put the filter onset after Tracktion's playback-start de-click ramp.
	const leadFrames = 480;
	const headerBytes = 44;
	const stereoFrameBytes = 4;
	fixture.buffer.fill(0, headerBytes, headerBytes + leadFrames * stereoFrameBytes);
	await importFiles(editor, [fixture]);
	const panel = group ? await openGroupEffects(page, editor) : await openEffectsForTrack(editor, 1);
	await addRackEffect(page, panel, scope, name);
	const dialog = page.getByRole('dialog', { name, exact: true });
	for (const [key, value] of Object.entries(params)) {
		if (key === 'rolloff') await chooseDropdown(page, dialog.getByRole('group', { name: 'Rolloff', exact: true }), `${value} dB/octave`);
		else if (key === 'filterType') await chooseDropdown(page, dialog.getByRole('group', { name: 'Filter type', exact: true }), 'High shelf');
		else await commitInput(dialog.locator(`[data-effect-param="${key}"]`).getByRole('spinbutton'), String(value));
	}
	await closeDialog(dialog);

	const exported = await exportSamples(page, editor);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: 96_000 }]);
	const dry = readWavePcm(fixture.buffer).channels[0];
	const expected = new Float32Array(dry.length);
	createStandardFilterProcessor({ type, sampleRate: 48_000, channelCount: 1, params }).processBlock([dry], [expected], dry.length);
	const frames = [31, 194, 439, 1932, 12_319, 31_265, 38_011].map(frame => frame + leadFrames);
	for (const frame of frames) expect(exported[frame]).toBeCloseTo(expected[frame], 5);
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0)).toBeGreaterThan(frames.at(-1));
	const live = await page.evaluate(frames => frames.map(frame => globalThis.__tracktionListening.streams[0][frame]), frames);
	for (const [index, frame] of frames.entries()) expect(live[index]).toBeCloseTo(expected[frame], 5);
});

async function openGroupEffects(page, editor) {
	await chooseCommandAction(page, editor, 'Window', 'Mixer');
	const mixer = editor.locator('[data-mixer-panel]');
	await mixer.getByRole('button', { name: 'Add group bus', exact: true }).click();
	await mixer.getByRole('combobox', { name: /^Output:/u }).nth(1).selectOption({ label: 'Group bus 1' });
	await mixer.locator('.kw-audio-editor__mixer-channel--group').first()
		.getByRole('button', { name: 'Select effect', exact: true }).first().click();
	return editor.locator('[data-workspace-panel="effects"]');
}
