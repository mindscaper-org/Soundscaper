/* SPDX-License-Identifier: AGPL-3.0-only */

import { createStandardFilterProcessor } from '../../src/common/editor/first-party-effects/standard/filters-dsp.ts';
import { initializePffft } from '../../src/common/editor/pffft.js';
import { createSoundscaperProject } from '../../src/soundscaper/editor-project.ts';
import { filterCurveEqProject, graphicEqProject } from '../../native/soundscaper-tracktion/tests/fir_equalizer_fixture.ts';
import { multichannelRackCases } from '../../native/soundscaper-tracktion/tests/multichannel_rack_fixture.ts';
import { readWavePcm } from '../helpers/read-wave-pcm.ts';
import { multichannelRackArchive, tracktionAudioFixtureArchive } from '../helpers/tracktion-wide-rack-archive.ts';
import { createWavFixture, expect, test } from './audio-editor-test-fixtures.js';
import { addRackEffect, bootEditor, chooseCommandAction, chooseDropdown, closeDialog, commitInput, disableNativeSavePicker,
	importFiles, openEffectsForTrack, openExportDialog, readDownloadBytes, waitForProjectActivation } from './audio-editor-test-helpers.js';
import { exportSamples } from './helpers/round2-audio-export.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';
import { expectTracktionSurroundRack } from './helpers/tracktion-wide-rack-checks.ts';

test.use({ browserCoverage: false, bypassCSP: true });

test('a desktop-only AI Denoise rack reports the Tracktion error on browser Play and Export', async ({ page }) => {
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
});

for (const [name, fixture] of [['Graphic EQ', graphicEqProject], ['Filter Curve EQ', filterCurveEqProject]]) test(`a saved ${name} rack exports every frame through Tracktion`, async ({ page }) => {
	await initializePffft();
	const { project, source, pcm, expected } = fixture();
	const file = await tracktionAudioFixtureArchive(project, [{ source, pcm }], name);
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	const editor = await bootEditor(page, '/embed/en/');
	await editor.locator('[data-aup4-input]').setInputFiles(file);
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
		let error = 0;
		for (const [frame, sample] of output.entries()) error = Math.max(error, Math.abs(sample - reference[frame]));
		expect(error).toBeLessThan(2e-6);
	}
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: source.frameCount }]);
});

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

test('the Mixer adds a shelf filter to 5.1 Master and Tracktion processes every channel', async ({ page }) => {
	const scenario = multichannelRackCases.find(({ label }) => label === 'wide Master shelf');
	const { project, source, expected, file } = await multichannelRackArchive(scenario, false);
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	await chooseCommandAction(page, editor, 'Window', 'Mixer');
	const master = editor.locator('.kw-audio-editor__mixer-channel--master');
	await master.getByRole('button', { name: 'Select effect', exact: true }).first().click();
	const effects = editor.locator('[data-workspace-panel="effects"]');
	await addRackEffect(page, effects, 'master', 'Shelf filter');
	const effect = page.getByRole('dialog', { name: 'Shelf filter', exact: true });
	await chooseDropdown(page, effect.getByRole('group', { name: 'Filter type', exact: true }), 'High shelf');
	await commitInput(effect.locator('[data-effect-param="frequency"]').getByRole('spinbutton'), String(scenario.params.frequency));
	await commitInput(effect.locator('[data-effect-param="gain"]').getByRole('spinbutton'), String(scenario.params.gain));
	await closeDialog(effect);
	await expectTracktionSurroundRack(page, editor, expected, source.frameCount, [560, 1593, 4121, 5103, 32_411, 35_503, 39_635]);
});
