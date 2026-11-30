/* SPDX-License-Identifier: AGPL-3.0-only */
import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, importFiles, disableNativeSavePicker, clipByName, openClipProperties, closeClipProperties, clipField, commitInput, chooseNestedCommandAction, chooseFileAction, downloadBytes } from './audio-editor-test-helpers.js';
import { chooseClipMediaSetting, expectClipMediaSettingChecked } from './audio-editor-clip-settings-test-helpers.js';
import { exportSamples } from './helpers/round2-audio-export.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';
import { parseMidiFile, writeMidiFile } from '../../src/common/editor/midi-file.ts';

test.use({ bypassCSP: true });

test('consecutive Tracktion exports retain the same built-in MIDI waveform', async ({ page }) => {
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	const rate = 48_000, end = 12_000;
	const buffer = Buffer.from(writeMidiFile({ sampleRate: rate, tempos: [], signatures: [], tracks: [{
		name: 'Repeatable tone', durationFrames: end, notes: [
			{ id: 'note', pitch: 69, startFrame: 0, durationFrames: end, channel: 0, velocity: 100 },
		],
	}] }));
	await importFiles(editor, [{ name: 'Repeatable tone.mid', mimeType: 'audio/midi', buffer }]);
	const first = await exportSamples(page, editor);
	const repeat = await exportSamples(page, editor);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end }, { start: 0, end }]);
	expect(first).toHaveLength(end);
	expect(Math.max(...first.map(Math.abs))).toBeGreaterThan(.04);
	expect(first.every((sample, frame) => sample === repeat[frame])).toBe(true);
});

// Neutral/linked report variants retain real source PCM and store/Scape/file custody in audio-editor-midi-conductor-channel-custody.test.ts.
for (const ratio of [2]) test(`MIDI linked pitch finishing report speed ${ratio}`, async ({ page }) => {
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	const bytes = writeMidiFile({ sampleRate: 48000, tempos: [], signatures: [], tracks: [{ name: 'Pitch programme', durationFrames: 96000, notes: [{ id: 'n', pitch: 69, velocity: 100, channel: 0, startFrame: 0, durationFrames: 96000 }] }] });
	await importFiles(editor, [{ name: 'Pitch programme.mid', mimeType: 'audio/midi', buffer: Buffer.from(bytes) }]);
	const properties = await openClipProperties(page, editor, clipByName(editor, 'Pitch programme'));
	await chooseClipMediaSetting(properties, 'Stretch with project tempo changes');
	await expectClipMediaSettingChecked(properties, 'Stretch with project tempo changes', true);
	await chooseClipMediaSetting(properties, 'Link pitch and tempo');
	await expectClipMediaSettingChecked(properties, 'Link pitch and tempo', true);
	await commitInput(clipField(properties, 'speedRatio'), String(ratio * 100));
	await expect(clipField(properties, 'pitchCents')).toHaveValue(String(ratio === 2 ? 12 : 0));
	await closeClipProperties(properties);
	const pcm = await exportSamples(page, editor);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: 48_000 }]);
	const portion = pcm.slice(12000, 36000);
	let crossings = 0;
	for (let i = 1; i < portion.length; i++) if (portion[i - 1] < 0 && portion[i] >= 0) crossings++;
	const frequency = crossings * 2;
	expect(frequency).toBeGreaterThan(440 * ratio - 8);
	expect(frequency).toBeLessThan(440 * ratio + 8);
	const downloading = page.waitForEvent('download');
	await chooseNestedCommandAction(page, editor, 'File', ['Export other', 'Export MIDI (beta)']);
	const download = await downloading;
	const delivered = parseMidiFile(await downloadBytes(download), { sampleRate: 48000 });
	await download.delete();
	const note = delivered.tracks.flatMap(track => track.notes)[0];
	expect(note.pitch).toBe(69);
	expect(note.durationFrames).toBe(96000 / ratio);
	await chooseFileAction(page, editor, 'Delivery Report');
	const dialog = page.getByRole('dialog', { name: 'Delivery Report', exact: true });
	await expect(dialog.locator('[data-delivery-report]')).toContainText('midi');
	if (ratio === 2) await expect(dialog).toContainText('Clip pitch settings are omitted. Export audio to retain the audible pitch.');
	const saving = page.waitForEvent('download');
	await dialog.getByRole('button', { name: 'Save report', exact: true }).click();
	const reportDownload = await saving;
	const saved = JSON.parse(new TextDecoder().decode(await downloadBytes(reportDownload)));
	await reportDownload.delete();
	console.log('MIDI_FINISHING_REPORT', JSON.stringify({ ratio, frequency, note, report: saved }));
	if (ratio === 1) expect(saved.counts.omitted).toBe(0);
	else expect(saved.counts.omitted, 'The report must disclose the unencoded audible pitch finishing').toBeGreaterThan(0);
});

test('independent MIDI clip speed and pitch and project playback speed use Tracktion', async ({ page }) => {
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	await installTracktionListeningCapture(page);
	await observeStaffPad(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	const buffer = Buffer.from(writeMidiFile({ sampleRate: 48_000, tempos: [], signatures: [], tracks: [
		{ name: 'Retimed voice', durationFrames: 96_000, notes: [
			{ id: 'n', pitch: 69, velocity: 100, channel: 0, startFrame: 0, durationFrames: 96_000 },
		], events: [
			{ frame: 9_600, status: 0xb0, data: [7, 0] },
			{ frame: 19_200, status: 0xb0, data: [7, 127] },
			{ frame: 48_000, status: 0xe0, data: [127, 127] },
		] },
	] }));
	await importFiles(editor, [{ name: 'Retimed voice.mid', mimeType: 'audio/midi', buffer }]);
	const clip = clipByName(editor, 'Retimed voice');
	let properties = await openClipProperties(page, editor, clip);
	await commitInput(clipField(properties, 'speedRatio'), '200');
	await closeClipProperties(properties);
	const samePitch = await exportSamples(page, editor);
	assertTone(samePitch, 12_000, 440);
	assertTone(samePitch, 26_400, 493.88);

	properties = await openClipProperties(page, editor, clip);
	await commitInput(clipField(properties, 'pitchCents'), '7');
	await closeClipProperties(properties);
	const pitched = await exportSamples(page, editor);
	expect(pitched.slice(5_400, 9_000).every(sample => Math.abs(sample) < .0001)).toBe(true);
	assertTone(pitched, 12_000, 659.26);
	assertTone(pitched, 26_400, 739.99);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual(Array(2).fill({ start: 0, end: 48_000 }));

	await editor.getByRole('slider', { name: 'Playhead', exact: true }).press('Home');
	await editor.getByRole('button', { name: 'Play options', exact: true }).click();
	const preserve = editor.getByRole('menuitem', { name: 'Preserve pitch', exact: true });
	if (await preserve.getAttribute('aria-checked') === 'true') await preserve.click();
	await editor.getByRole('slider', { name: 'Playback speed', exact: true }).fill('2');
	await page.keyboard.press('Escape');
	await editor.getByRole('button', { name: 'Play at speed', exact: true }).click();
	await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0)).toBeGreaterThan(18_000);
	const { streams: [pcm], settings } = await page.evaluate(() => globalThis.__tracktionListening);
	expect(settings[0]).toMatchObject({ kind: 'setPlaybackMonitoring', rate: 2 });
	expect(pcm.slice(2_700, 4_500).every(sample => Math.abs(sample) < .0001)).toBe(true);
	assertTone(pcm, 6_000, 1_318.51);
	assertTone(pcm, 13_200, 1_479.98);
	expect(await page.evaluate(() => globalThis.staffPadPlaybacks)).toBe(0);
});

test('MIDI formant-preserving pitch plays and exports through Tracktion', async ({ page }) => {
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	await installTracktionListeningCapture(page);
	await observeStaffPad(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	const buffer = Buffer.from(writeMidiFile({ sampleRate: 48_000, tempos: [], signatures: [], tracks: [
		{ name: 'Voice finish', durationFrames: 192_000, notes: [
			{ id: 'n', pitch: 69, velocity: 100, channel: 0, startFrame: 0, durationFrames: 192_000 },
		] },
	] }));
	await importFiles(editor, [{ name: 'Voice finish.mid', mimeType: 'audio/midi', buffer }]);
	const properties = await openClipProperties(page, editor, clipByName(editor, 'Voice finish'));
	await commitInput(clipField(properties, 'pitchCents'), '7');
	await chooseClipMediaSetting(properties, 'Optimize for voice / preserve formants');
	await expectClipMediaSettingChecked(properties, 'Optimize for voice / preserve formants', true);
	await closeClipProperties(properties);
	const pcm = await exportSamples(page, editor);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: 192_000 }]);
	assertTone(pcm, 12_000, 659.26);
	await editor.getByRole('slider', { name: 'Playhead', exact: true }).press('Home');
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0)).toBeGreaterThan(16_800);
	assertTone(await page.evaluate(() => globalThis.__tracktionListening.streams[0]), 12_000, 659.26);
	expect(await page.evaluate(() => globalThis.staffPadPlaybacks)).toBe(0);
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();
});

async function observeStaffPad(page) {
	await page.addInitScript(() => {
		globalThis.staffPadPlaybacks = 0;
		globalThis.Worker = new Proxy(globalThis.Worker, {
			construct(target, args) {
				const worker = Reflect.construct(target, args);
				if (args[1]?.name === 'audacity-staffpad-render') {
					const post = worker.postMessage.bind(worker);
					worker.postMessage = (message, ...options) => {
						if (message?.type === 'render') globalThis.staffPadPlaybacks++;
						post(message, ...options);
					};
				}
				return worker;
			},
		});
	});
}

function assertTone(samples, start, expected) {
	const portion = samples.slice(start, start + 4_800);
	expect(portion).toHaveLength(4_800);
	expect(portion.some(sample => Math.abs(sample) > .02)).toBe(true);
	const crossings = portion.filter((sample, index) => index > 0 && portion[index - 1] <= 0 && sample > 0).length;
	expect(Math.abs(crossings - expected / 10)).toBeLessThanOrEqual(1);
}
