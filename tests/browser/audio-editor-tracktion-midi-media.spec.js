/* SPDX-License-Identifier: AGPL-3.0-only */

import { readFile } from 'node:fs/promises';
import { createWavFixture, expect, test } from './audio-editor-test-fixtures.js';
import { midiInstrument, midiInstrumentLabel, selectMidiOption } from './audio-editor-midi-controls.js';
import {
	bootEditor, chooseExportProjectFileAction, chooseNestedCommandAction, clipByName, clipField, closeClipProperties, collectClientErrors, commitInput,
	disableNativeSavePicker, importFiles, openClipProperties, openSourceMonitor, showClipTimingFields,
} from './audio-editor-test-helpers.js';
import { setClipTimeFrames } from './audio-editor-clip-timing-test-helpers.js';
import { exportSamples } from './helpers/round2-audio-export.js';
import { chooseTrackMenuAction } from './helpers/track-menu.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';
import { writeMidiFile } from '../../src/common/editor/midi-file.ts';

test.use({ bypassCSP: true });

test('timeline Invert processes the Tracktion render of a stereo MIDI score', async ({ page }) => {
	const { editor, clip } = await setup(page, [note('held', 69, 0, 48_000)], false,
		{ events: [{ frame: 0, status: 0xb0, data: [10, 48] }] });
	await selectInstrument(page, editor, clip, 'sine');
	const before = await exportSamples(page, editor);
	assertTone(before, 12_000, 440);
	const rendersBeforeEffect = await page.evaluate(() => globalThis.tracktionRenderRanges.length);
	await clip.locator('.clip-header').click();
	await chooseNestedCommandAction(page, editor, 'Select', ['Region', 'Track start to end']);
	await chooseNestedCommandAction(page, editor, 'Effect', ['Special', 'Invert']);
	await expect(editor.locator('[data-status]')).toHaveText('Applied the Audacity effect.', { timeout: 20_000 });
	const after = await exportSamples(page, editor);
	expect(after).toHaveLength(before.length);
	const differences = after.slice(4_800, 43_200).map((value, index) => Math.abs(value + before[index + 4_800]));
	expect(Math.max(...differences)).toBeLessThan(.002);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges.length)).toBeGreaterThan(rendersBeforeEffect + 1);
});

test('Source editor inverts a selection of the same built-in MIDI audio heard on the timeline', async ({ page }) => {
	const { editor, clip } = await setup(page, [note('held', 69, 0, 48_000)], false);
	await selectInstrument(page, editor, clip, 'sine');
	const before = await exportSamples(page, editor);
	assertTone(before, 12_000, 440);
	const properties = await openSourceMonitor(page, editor, clip);
	const waveform = properties.getByRole('region', { name: 'Source waveform', exact: true });
	const bounds = await waveform.boundingBox();
	expect(bounds).not.toBeNull();
	const y = bounds.y + bounds.height / 2;
	await page.mouse.move(bounds.x + bounds.width / 4, y);
	await page.mouse.down();
	await page.mouse.move(bounds.x + bounds.width * 3 / 4, y, { steps: 4 });
	await page.mouse.up();
	await chooseNestedCommandAction(page, editor, 'Effect', ['Special', 'Invert']);
	await expect(editor.locator('[data-status]')).toHaveText('Applied the Audacity effect.', { timeout: 20_000 });
	await closeClipProperties(properties);
	const after = await exportSamples(page, editor);
	expect(after).toHaveLength(before.length);
	for (const [start, end, polarity] of [[4_800, 9_600, 1], [16_000, 32_000, -1], [38_400, 43_200, 1]]) {
		const differences = after.slice(start, end).map((value, index) => Math.abs(value - polarity * before[index + start]));
		expect(Math.max(...differences)).toBeLessThan(.002);
	}
});

test('Source editor 3-band waveform analyzes Tracktion’s built-in MIDI samples', async ({ page }) => {
	await page.addInitScript(() => {
		const analysisWorkers = new WeakSet();
		const post = Worker.prototype.postMessage;
		globalThis.frequencyWaveformInput = [];
		Worker.prototype.postMessage = function (message, ...args) {
			if (message?.type === 'start' && message.options?.crossovers) analysisWorkers.add(this);
			if (analysisWorkers.has(this) && message?.type === 'chunk') {
				const input = globalThis.frequencyWaveformInput;
				input.push(...new Float32Array(message.channels[0]).subarray(0, 9600 - input.length));
			}
			return Reflect.apply(post, this, [message, ...args]);
		};
	});
	const { editor, clip } = await setup(page, [note('held', 69, 0, 48_000)], false,
		{ events: [{ frame: 0, status: 0xb0, data: [10, 48] }] });
	await selectInstrument(page, editor, clip, 'sine');
	const audio = await exportSamples(page, editor);
	assertTone(audio, 4_800, 440);
	const source = await openSourceMonitor(page, editor, clip);
	await source.getByRole('region', { name: 'Source vertical ruler', exact: true }).click({ button: 'right' });
	await page.getByRole('menuitem', { name: '3-band waveform', exact: true }).click();
	const waveform = source.getByRole('region', { name: 'Source waveform', exact: true });
	await expect(waveform.locator('canvas').first()).toHaveAttribute('data-frequency-waveform-mode', 'waveform-three-band');
	const analyzed = await page.evaluate(() => globalThis.frequencyWaveformInput.slice(4_800));
	expect(analyzed).toHaveLength(4_800);
	const differences = analyzed.map((sample, index) => Math.abs(sample - audio[index + 4_800]));
	expect(Math.max(...differences)).toBeLessThan(.002);
});

test('Source editor spectrogram analyzes the rendered pitch of an editable MIDI clip', async ({ page }) => {
	test.setTimeout(60_000);
	await observeSpectrogramInput(page);
	const { editor, clip } = await setup(page, [note('held', 69, 0, 48_000)], false,
		{ events: [{ frame: 0, status: 0xb0, data: [10, 48] }] });
	await selectInstrument(page, editor, clip, 'sine');
	const properties = await openClipProperties(page, editor, clip);
	await commitInput(clipField(properties, 'pitchCents'), '12');
	await showClipTimingFields(properties);
	const clipStart = 12_000;
	await setClipTimeFrames(properties, 'startFrame', clipStart);
	await closeClipProperties(properties);
	const audio = await exportSamples(page, editor);
	assertTone(audio, clipStart + 12_000, 880);
	const source = await openSourceMonitor(page, editor, clip);
	const beforeSpectrogram = await page.evaluate(() => globalThis.legacySineRenders);
	await source.getByRole('region', { name: 'Source vertical ruler', exact: true }).click({ button: 'right' });
	await page.getByRole('menuitem', { name: 'Spectrogram', exact: true }).click();
	await expectSpectrogramInput(page, audio, clipStart);
	expect(await page.evaluate(() => globalThis.legacySineRenders)).toBe(beforeSpectrogram);
});

test('timeline spectrogram analyzes the rendered pitch of a recording', async ({ page }) => {
	await observeSpectrogramInput(page);
	await disableNativeSavePicker(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	const recording = createWavFixture({ name: 'Pitched recording.wav', channelCount: 2, sampleRate: 48_000, duration: 1, frequency: 440 });
	await importFiles(editor, [recording]);
	const clip = clipByName(editor, recording.name);
	const properties = await openClipProperties(page, editor, clip);
	await commitInput(clipField(properties, 'pitchCents'), '12');
	await closeClipProperties(properties);
	const audio = await exportSamples(page, editor);
	assertTone(audio, 12_000, 880);
	await chooseTrackMenuAction(page, editor, clip.locator('xpath=ancestor::div[@data-track-row]'), ['Track visualization', 'Spectrogram']);
	await expectSpectrogramInput(page, audio, 0);
});

test('the existing Reverse control sends synthesized MIDI audio to Tracktion playback and export', async ({ page }) => {
	const { editor, clip } = await setup(page, [note('low', 69, 0, 12_000), note('high', 81, 36_000, 12_000)]);
	await selectInstrument(page, editor, clip, 'sine');
	const forward = await exportSamples(page, editor);
	const properties = await openClipProperties(page, editor, clip);
	const reverse = properties.getByRole('switch', { name: 'Reverse', exact: true });
	await reverse.click();
	await expect(reverse).toBeChecked();
	await closeClipProperties(properties);

	const exported = await exportSamples(page, editor);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: 48_000 }, { start: 0, end: 48_000 }]);
	expect(await page.evaluate(() => globalThis.tracktionStreamRanges)).toContainEqual({ start: 0, end: 48_000 });
	const playback = await listen(page, editor);
	for (const samples of [exported, playback]) {
		assertTone(samples, 3_000, 880);
		assertTone(samples, 39_000, 440);
		expect(samples.slice(16_000, 32_000).every(value => Math.abs(value) < .0001)).toBe(true);
		// The realtime graph applies its own short ramp at the transport boundary.
		const start = samples === exported ? 0 : 1_000;
		const differences = samples.slice(start, 4_800).map((sample, index) => Math.abs(sample - forward[47_999 - start - index]));
		expect(Math.max(...differences)).toBeLessThan(samples === exported ? .002 : .0001);
	}
});

test('Reverse plays a MIDI source larger than Tracktion’s browser media budget', async ({ page }) => {
	test.setTimeout(60_000);
	const frameCount = 16_848_000;
	const { editor, clip } = await setup(page, [note('low', 69, 0, 12_000), note('high', 81, frameCount - 12_000, 12_000)],
		true, { durationFrames: frameCount, events: [{ frame: 0, status: 0xb0, data: [10, 65] }] });
	const properties = await openClipProperties(page, editor, clip);
	const reverse = properties.getByRole('switch', { name: 'Reverse', exact: true });
	await reverse.click();
	await expect(reverse).toBeChecked();
	await closeClipProperties(properties);

	const samples = await listen(page, editor, 12_000);
	assertTone(samples, 3_000, 880);
	expect(await page.evaluate(() => globalThis.tracktionStreamRanges)).toContainEqual({ start: 0, end: frameCount });
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();
});

test('Audio warp and transients changes the source rate of a MIDI clip through Tracktion', async ({ page }) => {
	const { editor, clip } = await setup(page, [note('held', 69, 0, 48_000)]);
	await clip.press('Enter');
	await chooseNestedCommandAction(page, editor, 'Effect', ['Pitch and tempo', 'Audio warp and transients']);
	const warp = page.getByRole('dialog', { name: 'Audio warp and transients', exact: true });
	await warp.getByRole('button', { name: 'Create identity warp map', exact: true }).click();
	await expect(warp).toContainText('Identity warp map created.');
	await warp.getByLabel('Outer position', { exact: true }).fill('24000');
	await warp.getByLabel('Source sample', { exact: true }).fill('36000');
	await warp.getByRole('button', { name: 'Add marker', exact: true }).click();
	await expect(warp.getByLabel('Marker 1 source sample', { exact: true })).toHaveValue('36000/1');
	await warp.getByRole('button', { name: 'Close', exact: true }).click();
	const exported = await exportSamples(page, editor);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: 48_000 }]);
	expect(await page.evaluate(() => globalThis.tracktionStreamRanges)).toContainEqual({ start: 0, end: 48_000 });
	for (const samples of [exported, await listen(page, editor)]) {
		assertTone(samples, 12_000, 660);
		assertTone(samples, 30_000, 220);
	}
});

test('a saved .sscape reopens with the same reversed MIDI audio and an editable score', async ({ browser, page }) => {
	const { editor, clip } = await setup(page, [note('low', 69, 0, 12_000), note('high', 81, 36_000, 12_000)], false);
	await selectInstrument(page, editor, clip, 'sine');
	const properties = await openClipProperties(page, editor, clip);
	const reverse = properties.getByRole('switch', { name: 'Reverse', exact: true });
	await reverse.click();
	await expect(reverse).toBeChecked();
	await closeClipProperties(properties);
	const before = await exportSamples(page, editor);
	const rendersBeforeSave = await page.evaluate(() => globalThis.tracktionStreamRanges.length);

	const downloading = page.waitForEvent('download');
	await chooseExportProjectFileAction(page, editor);
	const download = await downloading;
	const name = download.suggestedFilename();
	expect(name).toMatch(/\.sscape$/u);
	const archive = await readFile(await download.path());
	await download.delete();

	const context = await browser.newContext({ bypassCSP: true });
	try {
		const opened = await context.newPage();
		await disableNativeSavePicker(opened);
		await observeTracktionRenders(opened);
		const restored = await bootEditor(opened, new URL('/embed/en/', page.url()).href, { showProjectBin: false });
		await restored.locator('[data-aup4-input]').setInputFiles({ name, mimeType: 'application/vnd.soundscaper.scape+zip', buffer: archive });
		const restoredClip = clipByName(restored, 'MIDI source');
		await restoredClip.click();
		await chooseNestedCommandAction(opened, restored, 'Window', ['Piano roll (beta)']);
		await expect(midiInstrument(restored)).toContainText('Sine');
		await expect(restored.getByRole('combobox', { name: 'Selected note', exact: true })).toBeVisible();
		const after = await exportSamples(opened, restored);
		expect(after).toHaveLength(before.length);
		expect(Math.max(...after.map((sample, index) => Math.abs(sample - before[index])))).toBeLessThan(.0001);
		expect(await opened.evaluate(() => globalThis.tracktionStreamRanges)).toEqual([]);
		expect(await page.evaluate((start) => globalThis.tracktionStreamRanges.slice(start), rendersBeforeSave),
			'Tracktion renders the saved source before the archive is committed').toEqual([{ start: 0, end: 48_000 }]);
	} finally { await context.close(); }
});

test('Looped clip length repeats an editable MIDI source through Tracktion', async ({ page }) => {
	const { editor, clip } = await setup(page, [note('low', 69, 0, 12_000), note('high', 81, 36_000, 12_000)]);
	await clip.press('Enter');
	await clip.getByRole('slider', { name: 'Looped clip length', exact: true }).press('ArrowRight');
	const exported = await exportSamples(page, editor);
	expect(exported).toHaveLength(96_000);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: 96_000 }]);
	expect(await page.evaluate(() => globalThis.tracktionStreamRanges)).toContainEqual({ start: 0, end: 48_000 });
	for (const samples of [exported, await listen(page, editor, 92_000)]) {
		for (const start of [0, 48_000]) {
			assertTone(samples, start + 3_000, 440);
			assertTone(samples, start + 39_000, 880);
			expect(samples.slice(start + 18_000, start + 30_000).every(value => Math.abs(value) < .0001)).toBe(true);
		}
	}
});

for (const instrument of ['fluidsynth', 'libadlmidi']) test(`${instrument} sources reach Tracktion after an Instrument change`, async ({ page }) => {
	const { editor, clip } = await setup(page, [note('held', 69, 0, 48_000)]);
	await selectInstrument(page, editor, clip, instrument);
	const exported = await exportSamples(page, editor);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: 48_000 }]);
	expect(await page.evaluate(() => globalThis.tracktionStreamRanges)).toEqual([]);
	const played = await listen(page, editor);
	for (const samples of [exported, played]) {
		expect(Math.max(...samples.slice(12_000, 16_800).map(Math.abs))).toBeGreaterThan(.002);
	}
	const differences = exported.slice(12_000, 16_800).map((value, index) => Math.abs(value - played[index + 12_000]));
	expect(Math.max(...differences)).toBeLessThan(.00015);
});

test.describe('MIDI source synthesis under the shipped content security policy', () => {
	test.use({ bypassCSP: false });
	test('FluidSynth loads on demand and sends audio through Tracktion', async ({ page }) => {
		const errors = collectClientErrors(page);
		const wasm = [];
		page.on('request', request => { if (/\/libfluidsynth-[^/]*\.wasm$/u.test(request.url())) wasm.push(request); });
		await page.addInitScript(() => {
			const OriginalNode = globalThis.AudioWorkletNode;
			globalThis.AudioWorkletNode = class extends OriginalNode {
				constructor(context, name, options) {
					super(context, name, options);
					if (name !== 'soundscaper-tracktion-output') return;
					const analyser = context.createAnalyser();
					this.connect(analyser);
					const samples = new Float32Array(analyser.fftSize);
					globalThis.tracktionOutputPeak = () => {
						analyser.getFloatTimeDomainData(samples);
						return samples.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0);
					};
				}
			};
		});
		const { editor, clip } = await setup(page, [note('held', 69, 0, 48_000)], false);
		expect(wasm).toHaveLength(0);
		await selectInstrument(page, editor, clip, 'fluidsynth');
		const exported = await exportSamples(page, editor);
		expect(Math.max(...exported.slice(12_000, 16_800).map(Math.abs))).toBeGreaterThan(.002);
		await editor.getByRole('button', { name: 'Play', exact: true }).click();
		await expect.poll(() => page.evaluate(() => globalThis.tracktionOutputPeak?.() ?? 0), { intervals: [40, 50, 100] }).toBeGreaterThan(.002);
		expect(wasm.length).toBeGreaterThan(0);
		expect(errors).toEqual([]);
	});
});

function note(id, pitch, startFrame, durationFrames) {
	return { id, pitch, startFrame, durationFrames, channel: 0, velocity: 100 };
}

async function observeSpectrogramInput(page) {
	await page.addInitScript(() => {
		globalThis.spectralPcm = [];
		globalThis.legacySineRenders = 0;
		const post = Worker.prototype.postMessage;
		Worker.prototype.postMessage = function (message, ...args) {
			if (message?.type === 'timeline-spectrogram/v1') globalThis.spectralPcm.push({
				offset: message.sourceFrameOffset, values: Array.from(message.channels[0]),
			});
			if (message?.instrument === 'sine') globalThis.legacySineRenders++;
			return Reflect.apply(post, this, [message, ...args]);
		};
	});
}

async function expectSpectrogramInput(page, timelineAudio, clipStart) {
	await expect.poll(() => page.evaluate(() => globalThis.spectralPcm.some(({ offset, values }) =>
		offset <= 4_800 && offset + values.length >= 9_600))).toBe(true);
	const analyzed = await page.evaluate(() => {
		const { values, offset } = globalThis.spectralPcm.find(item => item.offset <= 4_800 && item.offset + item.values.length >= 9_600);
		return values.slice(4_800 - offset, 9_600 - offset);
	});
	const differences = analyzed.map((sample, index) => Math.abs(sample - timelineAudio[clipStart + index + 4_800]));
	expect(Math.max(...differences)).toBeLessThan(.002);
}

async function setup(page, notes, capture = true, { durationFrames = 48_000, events } = {}) {
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	if (capture) await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	const buffer = Buffer.from(writeMidiFile({ sampleRate: 48_000, tempos: [], signatures: [], tracks: [
		{ name: 'MIDI source', durationFrames, notes, events },
	] }));
	await importFiles(editor, [{ name: 'MIDI source.mid', mimeType: 'audio/midi', buffer }]);
	return { editor, clip: clipByName(editor, 'MIDI source') };
}

async function selectInstrument(page, editor, clip, instrument) {
	await clip.click();
	await chooseNestedCommandAction(page, editor, 'Window', ['Piano roll (beta)']);
	const select = midiInstrument(editor);
	await selectMidiOption(page, select, instrument);
	await expect(select).toContainText(midiInstrumentLabel(instrument));
	await expect(editor.getByText('All changes saved locally', { exact: true })).toBeVisible();
}

async function listen(page, editor, minimumFrames = 44_000) {
	await editor.getByRole('slider', { name: 'Playhead', exact: true }).press('Home');
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0), { timeout: 15_000 })
		.toBeGreaterThan(minimumFrames);
	return await page.evaluate(() => globalThis.__tracktionListening.streams[0]);
}

function assertTone(samples, start, frequency) {
	const range = samples.slice(start, start + 4_800);
	expect(range).toHaveLength(4_800);
	expect(Math.max(...range.map(Math.abs))).toBeGreaterThan(.02);
	const cycles = range.filter((value, index) => index > 0 && range[index - 1] <= 0 && value > 0).length;
	expect(Math.abs(cycles - frequency / 10)).toBeLessThanOrEqual(1);
}
