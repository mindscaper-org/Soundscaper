/* SPDX-License-Identifier: AGPL-3.0-only */

import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { multichannelRackCases } from '../../native/soundscaper-tracktion/tests/multichannel_rack_fixture.ts';
import { gateParameters, gateStep, multichannelGateProject } from '../../native/soundscaper-tracktion/tests/multichannel_gate_fixture.ts';
import { evaluateClipFadeAt } from '../../src/common/editor/audio-clip-transition-gain.ts';
import { truePeakLimiterLatency } from '../../src/common/editor/audacity-effects/true-peak-limiter-parameters.ts';
import { noiseGateLatencyFrames } from '../../src/common/editor/first-party-effects/standard/noise-gate-definition.ts';
import { createStandardFilterProcessor } from '../../src/common/editor/first-party-effects/standard/filters-dsp.ts';
import { createMidiClip } from '../../src/common/editor/midi-factory.ts';
import { withMidiTrackData } from '../../src/common/editor/midi-model.ts';
import { createAudioSource, createAudioTrack } from '../../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../../src/soundscaper/editor-project.ts';
import { readWavePcm } from '../helpers/read-wave-pcm.ts';
import { multichannelRackArchive, tracktionAudioFixtureArchive } from '../helpers/tracktion-wide-rack-archive.ts';
import { createWavFixture, expect, test } from './audio-editor-test-fixtures.js';
import { addRackEffect, bootEditor, chooseDropdown, clipByName, closeDialog, commitInput, disableNativeSavePicker,
	importFiles, openClipProperties, openEffectsForTrack, openExportDialog, readDownloadBytes, showClipTimingFields, waitForProjectActivation } from './audio-editor-test-helpers.js';
import { chooseClipMediaSetting, setClipGain } from './audio-editor-clip-settings-test-helpers.js';
import { setClipTimeFrames } from './audio-editor-clip-timing-test-helpers.js';
import { exportSamples } from './helpers/round2-audio-export.js';
import { persistedProject } from './helpers/complex-editing-workflows.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';
import { expectTracktionSurroundRack } from './helpers/tracktion-wide-rack-checks.ts';

test.use({ browserCoverage: false, bypassCSP: true });

const sampleRate = 48_000;
const bodyFrames = 24_000;
const fadeFrames = 2_400;
const delayFrames = 216_000;

test('Clip Properties adds Parametric EQ to a 5.1 clip using Tracktion', async ({ page }) => {
	const scenario = multichannelRackCases.find(({ label }) => label === 'clip Parametric EQ');
	const { project, source, pcm, file } = await multichannelRackArchive(scenario, false);
	const expected = pcm.map(signal => signal.map(sample => sample * 10 ** (-6 / 20)));
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	const panel = await openClipProperties(page, editor, editor.locator('[data-clip-id="clip"]'));
	await panel.getByText('Effects', { exact: true }).click();
	await addRackEffect(page, panel, 'track', 'Parametric EQ');
	const dialog = page.getByRole('dialog', { name: 'Parametric EQ', exact: true });
	await commitInput(dialog.locator('.audio-editor-parametric-eq__output input[type="number"]'), '-6');
	await closeDialog(dialog);
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	await expectTracktionSurroundRack(page, editor, expected, source.frameCount, [710, 1321, 3721, 7755, 12_411, 35_111]);
});

for (const [label, name, keys] of [
	['clip Tremolo', 'Tremolo', ['depth', 'phase', 'frequency']],
	['clip Audacity Echo', 'Echo', ['delaySeconds', 'decay']],
]) test(`Clip Properties adds a 5.1 ${name} on Tracktion`, async ({ page }) => {
	const scenario = multichannelRackCases.find(item => item.label === label);
	const { project, source, expected, file } = await multichannelRackArchive(scenario, false);
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	const panel = await openClipProperties(page, editor, editor.locator('[data-clip-id="clip"]'));
	await panel.getByText('Effects', { exact: true }).click();
	await addRackEffect(page, panel, 'track', name);
	const effect = page.getByRole('dialog', { name, exact: true });
	for (const key of keys) {
		await commitInput(effect.locator(`[data-effect-param="${key}"] input[type="number"]`), String(scenario.params[key]));
	}
	if (name === 'Tremolo') {
		await chooseDropdown(page, effect.getByRole('group', { name: 'Waveform', exact: true }), 'Square');
	}
	await closeDialog(effect);
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	await expectTracktionSurroundRack(page, editor, expected, source.frameCount, [561, 1556, 3721, 5384, 7755, 12_411, 38_817]);
});

for (const [label, name, scales] of [
	['clip Noise Gate with lookahead', 'Noise gate', { threshold: 1, attack: 1000, hold: 1000, release: 1000, rangeDb: 1, gateFrequency: .001 }],
	['clip Bass and Treble', 'Bass and Treble', { bassDb: 1, trebleDb: 1, volumeDb: 1 }],
	['clip Classic Filters Butterworth', 'Classic Filters', { order: 1, cutoffHz: 1 }],
	['clip Phaser', 'Phaser', { stages: 1, dryWet: 1, frequency: 1, phaseDegrees: 1, depth: 1, feedbackPercent: 1, outputGainDb: 1 }],
	['clip Wahwah', 'Wahwah', { frequency: 1, phaseDegrees: 1, depthPercent: 1, resonance: 1, frequencyOffsetPercent: 1, outputGainDb: 1 }],
	['clip Distortion with DC block', 'Distortion', { thresholdDb: 1, parameter1: 1, parameter2: 1 }],
	['clip De-esser', 'De-esser', { frequency: 1, threshold: 1, reduction: 1, attack: 1, release: 1 }],
	['clip Multiband Compressor', 'Multiband compressor', { lowCrossover: 1, highCrossover: 1, lowThreshold: 1,
		lowRatio: 1, lowGain: 1, midThreshold: 1, midRatio: 1, midGain: 1, highThreshold: 1, highRatio: 1, highGain: 1, attack: 1, release: 1 }],
	['clip Audacity Compressor', 'Compressor', { thresholdDb: 1, makeupGainDb: 1, kneeWidthDb: 1,
		ratio: 1, lookaheadMs: 1, attackMs: 1, releaseMs: 1 }],
	['clip Audacity Limiter with true peak', 'Limiter', { thresholdDb: 1, makeupTargetDb: 1, kneeWidthDb: 1, lookaheadMs: 1, releaseMs: 1 }],
]) test(`Clip Properties adds ${name} to a 5.1 clip using Tracktion`, async ({ page }) => {
	const scenario = multichannelRackCases.find(item => item.label === label);
	const { project, source, expected, file } = await multichannelRackArchive(scenario, false);
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	const panel = await openClipProperties(page, editor, editor.locator('[data-clip-id="clip"]'));
	await panel.getByText('Effects', { exact: true }).click();
	await addRackEffect(page, panel, 'track', name);
	const dialog = page.getByRole('dialog', { name, exact: true });
	for (const [parameter, scale] of Object.entries(scales)) {
		await commitInput(dialog.locator(`[data-effect-param="${parameter}"] input[type="number"]`),
			String(Number((scenario.params[parameter] * scale).toFixed(6))));
	}
	if (scenario.type === 'noise-gate') {
		await dialog.getByRole('button', { name: 'More options', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Advanced settings', exact: true }).click();
		await commitInput(dialog.getByRole('spinbutton', { name: 'Lookahead', exact: true }), String(scenario.params.lookahead));
	}
	if (scenario.type === 'audacity-distortion') {
		await chooseDropdown(page, dialog.locator('[data-effect-param="mode"]'), 'Soft Clipping');
		await dialog.locator('[data-effect-param="dcBlock"]').getByRole('checkbox').check();
	}
	if (scenario.type === 'audacity-limiter') await dialog.getByRole('checkbox', { name: 'Limit True Peaks', exact: true }).check();
	await closeDialog(dialog);
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	const latency = scenario.type === 'noise-gate' ? noiseGateLatencyFrames(scenario.params, source.sampleRate)
		: scenario.type === 'audacity-compressor' ? Math.trunc(scenario.params.lookaheadMs * source.sampleRate / 1000)
			: scenario.type === 'audacity-limiter' ? truePeakLimiterLatency(scenario.params.lookaheadMs, source.sampleRate) : 0;
	await expectTracktionSurroundRack(page, editor, expected, source.frameCount, [545, 605, 1321, 5384, 12_411, 14_679, 35_111], latency);
});

test('Bass and Treble output volume changes on the playing Tracktion rack', async ({ page }) => {
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/en/', { showProjectBin: false });
	await importFiles(editor, [createWavFixture({ name: 'Bass and Treble programme.wav', frequency: 750,
		duration: 12, sampleRate, channelCount: 2, channelAmplitudes: [.25, .25] })]);
	const panel = await openEffectsForTrack(editor, 1);
	await addRackEffect(page, panel, 'track', 'Bass and Treble');
	const dialog = page.getByRole('dialog', { name: 'Bass and Treble', exact: true });
	await editor.getByRole('button', { name: 'Play', exact: true }).press('Enter');
	const peak = () => page.evaluate(() => Math.max(0, ...(globalThis.__tracktionListening.streams[0]?.slice(-2048) ?? []).map(Math.abs)));
	await expect.poll(peak).toBeCloseTo(.25, 3);
	await commitInput(dialog.getByRole('spinbutton', { name: 'Output volume (dB)', exact: true }), '6');
	await expect.poll(peak).toBeCloseTo(.25 * 10 ** (.3), 3);
	expect(await page.evaluate(() => {
		const { rackEdits, streams } = globalThis.__tracktionListening;
		return { volume: rackEdits.at(-1)?.settings.volumeDb, outputStreams: streams.length };
	})).toEqual({ volume: 6, outputStreams: 1 });
	await editor.getByRole('button', { name: 'Stop', exact: true }).press('Enter');
});

test('Distortion clipping threshold changes on the playing Tracktion rack', async ({ page }) => {
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/en/', { showProjectBin: false });
	await importFiles(editor, [createWavFixture({ name: 'Distortion programme.wav', frequency: 750,
		duration: 12, sampleRate, channelCount: 2, channelAmplitudes: [.25, .25] })]);
	const panel = await openEffectsForTrack(editor, 1);
	await addRackEffect(page, panel, 'track', 'Distortion');
	const dialog = page.getByRole('dialog', { name: 'Distortion', exact: true });
	await commitInput(dialog.locator('[data-effect-param="parameter2"] input[type="number"]'), '0');
	await editor.getByRole('button', { name: 'Play', exact: true }).press('Enter');
	const peak = () => page.evaluate(() => Math.max(0, ...(globalThis.__tracktionListening.streams[0]?.slice(-2048) ?? []).map(Math.abs)));
	await expect.poll(peak).toBeCloseTo(.375, 3);
	await commitInput(dialog.locator('[data-effect-param="thresholdDb"] input[type="number"]'), '-18');
	await expect.poll(peak).toBeCloseTo(10 ** (-18 / 20), 3);
	expect(await page.evaluate(() => {
		const { rackEdits, streams } = globalThis.__tracktionListening;
		return { threshold: rackEdits.at(-1)?.settings.thresholdDb, outputStreams: streams.length };
	})).toEqual({ threshold: -18, outputStreams: 1 });
	await editor.getByRole('button', { name: 'Stop', exact: true }).press('Enter');
});

test('changing Tremolo depth keeps the running Tracktion oscillator in phase', async ({ page }) => {
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/en/', { showProjectBin: false });
	const recording = createWavFixture({ name: 'Tremolo programme.wav', sampleRate, duration: 8, channelCount: 1 });
	for (let i = 44; i < recording.buffer.length; i += 2) recording.buffer.writeInt16LE(8192, i);
	await importFiles(editor, [recording]);
	const panel = await openEffectsForTrack(editor, 1);
	await addRackEffect(page, panel, 'track', 'Tremolo');
	const effect = page.getByRole('dialog', { name: 'Tremolo', exact: true });
	await commitInput(effect.locator('[data-effect-param="frequency"] input[type="number"]'), '1.15');
	const depth = effect.locator('[data-effect-param="depth"] input[type="number"]');
	await commitInput(depth, '0');
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0)).toBeGreaterThan(12_000);
	await commitInput(depth, '100');
	await expect.poll(() => page.evaluate(rate => {
		const pcm = globalThis.__tracktionListening.streams[0];
		const dry = pcm[4096];
		const start = pcm.length - 2048;
		let error = 0;
		for (let frame = start; frame < pcm.length; frame += 31) {
			const gain = .5 - .5 * Math.cos(2 * Math.PI * 1.15 * frame / rate);
			error = Math.max(error, Math.abs(dry * gain - pcm[frame]));
		}
		return error;
	}, sampleRate)).toBeLessThan(.00001);
	expect(await page.evaluate(() => globalThis.__tracktionListening.streams.length)).toBe(1);
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();
});

test('Clip Properties adds a 5.1 Bitcrusher with noise-shaped dither and cubic reconstruction', async ({ page }) => {
	const scenario = multichannelRackCases.find(({ label }) => label === 'clip Bitcrusher');
	const { project, source, expected, file } = await multichannelRackArchive(scenario, false);
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	const panel = await openClipProperties(page, editor, editor.locator('[data-clip-id="clip"]'));
	await panel.getByText('Effects', { exact: true }).click();
	await addRackEffect(page, panel, 'track', 'Bitcrusher');
	const effect = page.getByRole('dialog', { name: 'Bitcrusher', exact: true });
	for (const key of ['bitDepth', 'downsampling', 'mix']) {
		await commitInput(effect.locator(`[data-effect-param="${key}"] input`), String(scenario.params[key]));
	}
	await chooseDropdown(page, effect.getByRole('group', { name: 'Dither', exact: true }), 'Noise-shaped');
	await chooseDropdown(page, effect.getByRole('group', { name: 'Interpolation', exact: true }), 'Cubic');
	await closeDialog(effect);
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	await expectTracktionSurroundRack(page, editor, expected, source.frameCount, [1209, 1210, 1555, 3191, 6992, 12_411, 43_018]);
});

test('Play restarts Master Bitcrusher dither and decimation after Stop', async ({ page }) => {
	const scenario = multichannelRackCases.find(({ label }) => label === 'narrowing Master Bitcrusher');
	const { project, expected, file } = await multichannelRackArchive(scenario);
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	const frames = [702, 919, 1103, 1551, 2443, 3197, 4289, 6581];
	for (const run of [0, 1]) {
		await editor.getByRole('button', { name: 'Play', exact: true }).click();
		await expect.poll(() => page.evaluate(run => globalThis.__tracktionListening.streams[run]?.length ?? 0, run))
			.toBeGreaterThan(frames.at(-1));
		const actual = await page.evaluate(({ frames, run }) =>
			frames.map(frame => globalThis.__tracktionListening.streams[run][frame]), { frames, run });
		for (const [index, frame] of frames.entries()) {
			expect(actual[index], `playback ${run + 1}, frame ${frame}`).toBeCloseTo(expected[0][frame], 5);
		}
		await editor.getByRole('button', { name: 'Stop', exact: true }).click();
	}
});

test('Clip Properties adds a 5.1 clip Gate that detects the rear channel through Tracktion', async ({ page }) => {
	const { project, source, takes, expected } = multichannelGateProject('5.1 clip self detection', false);
	const file = await tracktionAudioFixtureArchive(project, takes, '5.1 clip Gate');
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	const panel = await openClipProperties(page, editor, clipByName(editor, 'Programme'));
	await panel.getByText('Effects', { exact: true }).click();
	await addRackEffect(page, panel, 'track', 'Gate');
	const effect = page.getByRole('dialog', { name: 'Gate', exact: true });
	for (const [key, value] of Object.entries(gateParameters)) {
		await commitInput(effect.locator(`[data-effect-param="${key}"] input`), String(value));
	}
	await closeDialog(effect);
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	await expectTracktionSurroundRack(page, editor, expected, source.frameCount, [4003, 12_001, 12_119, 18_179, gateStep, gateStep + 877, 41_299]);
});

test('Clip Properties adds a Tracktion delay to a 5.1 clip', async ({ page }) => {
	const scenario = multichannelRackCases.find(({ label }) => label === 'clip delay');
	const { project, source, expected, file } = await multichannelRackArchive(scenario, false);
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await editor.locator('[data-aup4-input]').setInputFiles(file);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	const clip = editor.locator('[data-clip-id="clip"]');
	const panel = await openClipProperties(page, editor, clip);
	await panel.getByText('Effects', { exact: true }).click();
	await addRackEffect(page, panel, 'track', 'Feedback delay');
	const effect = page.getByRole('dialog', { name: 'Feedback delay', exact: true });
	for (const [key, value] of Object.entries(scenario.params)) {
		await commitInput(effect.locator(`[data-effect-param="${key}"] input`), String(value));
	}
	await closeDialog(effect);
	await expectTracktionSurroundRack(page, editor, expected, source.frameCount, [561, 1217, 1555, 1973, 5801, 31_547, 37_113]);
});

test('Clip Properties feeds clip gain and fade into a Tracktion filter before its audible release', async ({ page }) => {
	const { editor, input } = await prepareClipRack(page, 'Low-pass filter', { frequency: 5 });
	const exported = await exportSamples(page, editor, { includeTail: true });
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: exported.length }]);
	const expected = new Float32Array(exported.length);
	const dry = new Float32Array(exported.length);
	dry.set(input);
	createStandardFilterProcessor({ type: 'lowpass-filter', sampleRate, channelCount: 1,
		params: { frequency: 5, rolloff: 6 } }).processBlock([dry], [expected], dry.length);
	expect(expected[bodyFrames + 128]).toBeGreaterThan(.03);
	const frames = [941, 4755, bodyFrames - 1700, bodyFrames - 64, bodyFrames + 128, bodyFrames + 960];
	await expectClipSamples(page, editor, exported, expected, frames);
	expect(Math.abs(exported.at(-1))).toBeLessThan(.0001);
	await editor.getByRole('button', { name: 'Play', exact: true }).waitFor();

	const dialog = await openExportDialog(page, editor);
	await chooseDropdown(page, dialog.locator('[data-export-field="output"]'), 'Individual clips (split by clips)');
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	const download = dialog.locator('[data-export-download]');
	await expect(download).toBeVisible();
	const archive = new ZipReader(new Uint8ArrayReader(await readDownloadBytes(page, download)), { useWebWorkers: false });
	try {
		const entries = await archive.getEntries();
		expect(entries).toHaveLength(1);
		const pcm = readWavePcm(await entries[0].getData(new Uint8ArrayWriter()));
		expect(pcm.channels[0]).toHaveLength(bodyFrames);
		for (const frame of frames.filter(frame => frame < bodyFrames)) expect(pcm.channels[0][frame]).toBeCloseTo(expected[frame], 4);
	} finally { await archive.close(); }
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([
		{ start: 0, end: exported.length }, { start: 0, end: bodyFrames },
	]);
});

for (const channelCount of [1, 2]) test(`Clip Properties keeps a Tracktion delay tail on a ${channelCount}-channel clip in playback and export`, async ({ page }) => {
	const { editor, input } = await prepareClipRack(page, 'Feedback delay', { time: 4.5, mix: 1, feedback: 0 }, channelCount);
	const exported = await exportSamples(page, editor, { includeTail: true });
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: bodyFrames + delayFrames }]);
	expect(exported.length).toBe(bodyFrames + delayFrames);
	const expected = new Float32Array(exported.length);
	expected.set(input, delayFrames);
	const frames = [941, bodyFrames - 64, delayFrames + 941, delayFrames + 4755,
		delayFrames + bodyFrames - 1700, delayFrames + bodyFrames - 640];
	await expectClipSamples(page, editor, exported, expected, frames);
});

test('Clip Properties uses the Tracktion Gate and bypasses the clip rack on demand', async ({ page }) => {
	const { editor, input, panel } = await prepareClipRack(page, 'Gate', { threshold: -6, rangeDb: -30 });
	const exported = await exportSamples(page, editor);
	const frames = [941, 4755, bodyFrames - 1700, bodyFrames - 64];
	await expectClipSamples(page, editor, exported, input.map(sample => sample * 10 ** (-30 / 20)), frames);
	await editor.getByRole('button', { name: 'Play', exact: true }).waitFor();
	await panel.getByRole('button', { name: 'Disable all track effects', exact: true }).click();
	await expect(panel.getByRole('button', { name: 'Enable all track effects', exact: true })).toBeVisible();
	const bypassed = await exportSamples(page, editor);
	expect(bypassed).toHaveLength(bodyFrames);
	for (const frame of frames) expect(bypassed[frame]).toBeCloseTo(input[frame], 4);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([
		{ start: 0, end: bodyFrames }, { start: 0, end: bodyFrames },
	]);
});

test('a saved multichannel MIDI clip insert plays and exports its native tail, then bypasses from Clip Properties', async ({ page }) => {
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	const body = 6_000, delay = 12_000;
	const source = createAudioSource({ id: 'score-audio', sampleRate, frameCount: body, channelCount: 1 });
	const project = createSoundscaperProject({ id: 'saved-multichannel-clip-rack', sampleRate, sources: [source],
		tracks: [withMidiTrackData(createAudioTrack({ id: 'score', clipIds: ['notes'] }), { version: 1, instrument: 'triangle' })],
		clips: [createMidiClip({ id: 'notes', title: 'Two MIDI channels', sourceId: source.id, durationFrames: body, notes: [
			{ id: 'low', pitch: 69, channel: 0, velocity: 100, startFrame: 0, durationFrames: body },
			{ id: 'high', pitch: 81, channel: 15, velocity: 100, startFrame: 0, durationFrames: body },
		] })] });
	const archive = await tracktionAudioFixtureArchive(project, [{ source, pcm: [new Float32Array(body)] }], 'Two MIDI channels');
	await editor.locator('[data-aup4-input]').setInputFiles(archive);
	await expect(editor).toHaveAttribute('data-project-id', project.id);
	await waitForProjectActivation(editor);
	const clip = clipByName(editor, 'Two MIDI channels');
	const panel = await openClipProperties(page, editor, clip);
	await showClipTimingFields(panel);
	await setClipTimeFrames(panel, 'durationFrame', body);
	await panel.getByText('Effects', { exact: true }).click();
	await addRackEffect(page, panel, 'track', 'Feedback delay');
	const effect = page.getByRole('dialog', { name: 'Feedback delay', exact: true });
	for (const [key, value] of [['time', .25], ['mix', 1], ['feedback', 0]]) {
		await commitInput(effect.locator(`[data-effect-param="${key}"] input`), String(value));
	}
	await closeDialog(effect);
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	const exported = await exportSamples(page, editor, { includeTail: true });
	expect(exported).toHaveLength(body + delay);
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0), { timeout: 12_000 })
		.toBeGreaterThan(delay + body - 256);
	const playback = await page.evaluate(() => globalThis.__tracktionListening.streams[0]);
	for (const samples of [playback, exported]) {
		for (const hz of [440, 880]) {
			expect(toneMagnitude(samples.slice(1_200, 3_600), hz)).toBeLessThan(.001);
			expect(toneMagnitude(samples.slice(delay + 1_200, delay + 3_600), hz)).toBeGreaterThan(.025);
		}
	}
	await editor.getByRole('button', { name: 'Play', exact: true }).waitFor();
	await panel.getByRole('button', { name: 'Disable all track effects', exact: true }).click();
	await expect(panel.getByRole('button', { name: 'Enable all track effects', exact: true })).toBeVisible();
	const bypassed = await exportSamples(page, editor, { includeTail: true });
	expect(bypassed).toHaveLength(body);
	for (const hz of [440, 880]) expect(toneMagnitude(bypassed.slice(1_200, 3_600), hz)).toBeGreaterThan(.025);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([
		{ start: 0, end: body + delay }, { start: 0, end: body },
	]);
});

function toneMagnitude(samples, frequency) {
	let real = 0, imaginary = 0;
	for (const [frame, sample] of samples.entries()) {
		const phase = 2 * Math.PI * frequency * frame / sampleRate;
		real += sample * Math.cos(phase);
		imaginary += sample * Math.sin(phase);
	}
	return 2 * Math.hypot(real, imaginary) / samples.length;
}

for (const channelCount of [1, 2]) test(`Tracktion plays and exports clip polarity and Invert inserts with ${channelCount} source channels`, async ({ page }) => {
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/embed/en/');
	const fixture = createWavFixture({ name: 'Polarity.wav', sampleRate, frequency: 1000, duration: .5, channelCount });
	await importFiles(editor, [fixture]);
	const panel = await openClipProperties(page, editor, clipByName(editor, fixture.name));
	await showClipTimingFields(panel);
	const frames = [942, 2923, 4753, 16_623];
	const original = await exportSamples(page, editor);
	expect(Math.abs(original[frames[0]])).toBeGreaterThan(.1);
	const originalPlayback = await playClipSamples(page, editor, frames, 0);
	await editor.getByRole('button', { name: 'Play', exact: true }).waitFor();
	await chooseClipMediaSetting(panel, 'Invert');
	const inverted = await exportSamples(page, editor);
	for (const frame of frames) expect(inverted[frame]).toBeCloseTo(-original[frame], 4);
	const invertedPlayback = await playClipSamples(page, editor, frames, 1);
	for (const [index, value] of invertedPlayback.entries()) expect(value).toBeCloseTo(-originalPlayback[index], 4);
	await editor.getByRole('button', { name: 'Play', exact: true }).waitFor();
	await panel.getByText('Effects', { exact: true }).click();
	await addRackEffect(page, panel, 'track', 'Invert');
	const twice = await exportSamples(page, editor);
	for (const frame of frames) expect(twice[frame]).toBeCloseTo(original[frame], 4);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([
		{ start: 0, end: bodyFrames }, { start: 0, end: bodyFrames }, { start: 0, end: bodyFrames },
	]);
});

async function prepareClipRack(page, name, params, channelCount = 2) {
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/embed/en/');
	const fixture = createWavFixture({ name: 'Clip rack source.wav', sampleRate, frequency: 1000, duration: .5, channelCount });
	// A short silent lead-in leaves the stock clip-start de-click ramp outside the test input.
	for (let frame = 0; frame < bodyFrames; frame++) {
		const offset = 44 + frame * channelCount * 2;
		fixture.buffer.writeInt16LE(frame < 480 ? 0 : 12_288, offset);
		if (channelCount === 2) fixture.buffer.writeInt16LE(frame < 480 ? 0 : -4096, offset + 2);
	}
	await importFiles(editor, [fixture]);
	const panel = await openClipProperties(page, editor, clipByName(editor, fixture.name));
	await setClipGain(panel, -6);
	await showClipTimingFields(panel);
	await setClipTimeFrames(panel, 'fadeOutFrame', fadeFrames);
	await panel.getByText('Effects', { exact: true }).click();
	await addRackEffect(page, panel, 'track', name);
	const dialog = page.getByRole('dialog', { name, exact: true });
	for (const [key, value] of Object.entries(params)) {
		await commitInput(dialog.locator(`[data-effect-param="${key}"] input`), String(value));
	}
	await closeDialog(dialog);
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	const { clips: [clip] } = await persistedProject(page, await editor.getAttribute('data-project-id'));
	expect(clip.fadeOutFrames).toBe(fadeFrames);
	expect(clip.gain).toBeCloseTo(10 ** (-6 / 20), 7);
	const trackGain = channelCount === 1 ? Math.SQRT1_2 : 1;
	const input = readWavePcm(fixture.buffer).channels[0].map((sample, frame) => sample * clip.gain * trackGain
		* evaluateClipFadeAt(frame, bodyFrames, clip.fadeInFrames, 'in', clip.fadeInShape)
		* evaluateClipFadeAt(frame, bodyFrames, fadeFrames, 'out', clip.fadeOutShape));
	return { editor, input, panel };
}

async function expectClipSamples(page, editor, exported, expected, frames) {
	for (const frame of frames) expect(exported[frame]).toBeCloseTo(expected[frame], 4);
	const played = await playClipSamples(page, editor, frames, 0);
	for (const [index, frame] of frames.entries()) expect(played[index]).toBeCloseTo(expected[frame], 4);
}

async function playClipSamples(page, editor, frames, stream) {
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.evaluate(stream => globalThis.__tracktionListening.streams[stream]?.length ?? 0, stream), { timeout: 12_000 })
		.toBeGreaterThan(frames.at(-1));
	return page.evaluate(({ frames, stream }) => frames.map(frame => globalThis.__tracktionListening.streams[stream][frame]), { frames, stream });
}
