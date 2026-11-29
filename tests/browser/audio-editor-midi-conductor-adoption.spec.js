/* SPDX-License-Identifier: AGPL-3.0-only */
import { strFromU8, unzipSync } from 'fflate';
import { createWavFixture, expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseExportProjectFileAction, clipByName, closeClipProperties, disableNativeSavePicker, downloadBytes, importFiles, openClipProperties } from './audio-editor-test-helpers.js';
import { setClipTimeFrames } from './audio-editor-clip-timing-test-helpers.js';
import { exportSamples } from './helpers/round2-audio-export.js';
import { persistedProject } from './helpers/complex-editing-workflows.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';
import { writeMidiFile } from '../../src/common/editor/midi-file.ts';
import { readMidiClip } from '../../src/common/editor/midi-model.ts';

test.use({ bypassCSP: true });

test('imported MIDI tempo and meter survive Tracktion playback, move, trim, and export', async ({ page }) => {
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/embed/en/');
	const buffer = Buffer.from(writeMidiFile({ sampleRate: 48_000,
		tempos: [{ frame: 0, bpm: 120 }, { frame: 24_000, bpm: 60 }],
		signatures: [{ frame: 0, numerator: 4, denominator: 4 },
			{ frame: 24_000, numerator: 6, denominator: 8, clocksPerMetronomeClick: 36 }],
		tracks: [{ name: 'Changing tempo', durationFrames: 48_000,
			events: [{ frame: 24_000, status: 0xff, metaType: 6, data: [65] }],
			notes: [
				{ id: 'first', pitch: 69, startFrame: 0, durationFrames: 9_600, channel: 0, velocity: 100, releaseVelocity: 64 },
				{ id: 'second', pitch: 81, startFrame: 28_800, durationFrames: 12_000, channel: 0, velocity: 100 },
			],
		}],
	}));
	await importFiles(editor, [{ name: 'Changing tempo.mid', mimeType: 'audio/midi', buffer }]);
	const clip = clipByName(editor, 'Changing tempo');
	await expect(clip).toBeVisible();
	const properties = await openClipProperties(page, editor, clip);
	await setClipTimeFrames(properties, 'sourceInFrame', 4_800);
	await setClipTimeFrames(properties, 'startFrame', 9_600);
	await closeClipProperties(properties);
	const samples = await exportSamples(page, editor);
	expect(samples.slice(0, 9_600).every(sample => Math.abs(sample) < .0001)).toBe(true);
	checkTone(samples, 10_800, 440);
	expect(samples.slice(16_000, 33_500).every(sample => Math.abs(sample) < .0001)).toBe(true);
	checkTone(samples, 35_000, 880);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: samples.length }]);

	const saved = await persistedProject(page, await editor.getAttribute('data-project-id'));
	const score = readMidiClip(saved.clips.find(candidate => candidate.title === 'Changing tempo'));
	expect(score.interchange.tempos).toEqual([{ frame: 0, bpm: 120 }, { frame: 24_000, bpm: 60 }]);
	expect(score.interchange.signatures.at(-1)).toMatchObject({ frame: 24_000, numerator: 6, denominator: 8, clocksPerMetronomeClick: 36 });
	expect(score.notes[0].releaseVelocity).toBe(64);

	const playhead = editor.getByRole('slider', { name: 'Playhead', exact: true });
	await playhead.press('Home');
	for (let i = 0; i < 8; ++i) await playhead.press('Shift+ArrowRight');
	await expect(playhead).toHaveAttribute('aria-valuenow', '38400');
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0)).toBeGreaterThan(3_600);
	checkTone(await page.evaluate(() => globalThis.__tracktionListening.streams[0].slice(0, 3_600)), 1_200, 880);
});

function checkTone(samples, start, frequency) {
	const window = samples.slice(start, start + 2_400);
	expect(window).toHaveLength(2_400);
	expect(window.some(sample => Math.abs(sample) > .02)).toBe(true);
	const crossings = window.filter((sample, index) => index > 0 && sample > 0 && window[index - 1] <= 0).length;
	expect(Math.abs(crossings - frequency / 20)).toBeLessThanOrEqual(1);
}

// Deterministic conductor variants retain real synthesis/store/Scape custody in audio-editor-midi-conductor-channel-custody.test.ts.
for (const existing of [true]) test(`File Import retains a fast MIDI source with existing audio=${existing}`, async ({ page }) => {
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	if (existing) await importFiles(editor, [createWavFixture({ name: 'Existing.wav', duration: .1, channelCount: 1, frequency: 330 })]);
	await expect(editor).toHaveAttribute('data-clip-count', existing ? '1' : '0');
	await importFiles(editor, [{ name: 'Fast.mid', mimeType: 'audio/midi', buffer: Buffer.from(fastMidi()) }]);
	await expect(clipByName(editor, 'Fast')).toBeVisible();
	await expect(editor).toHaveAttribute('data-clip-count', existing ? '2' : '1');
	const downloading = page.waitForEvent('download');
	await chooseExportProjectFileAction(page, editor);
	const download = await downloading;
	const project = JSON.parse(strFromU8(unzipSync(await downloadBytes(download))['project.json']));
	await download.delete();
	const clip = project.clips.find(candidate => candidate.title === 'Fast');
	expect(clip).toBeTruthy();
	const data = readMidiClip(clip);
	expect(data.interchange.tempos[0].bpm).toBe(1200);
	expect(data.notes[0].durationFrames).toBe(24_000);
	expect(project.sources.find(source => source.id === clip.sourceId).frameCount).toBe(24_000);
	expect(project.tempo.bpm).toBe(120);
	expect(project.tempo.timeSignature).toEqual({ numerator: existing ? 4 : 3, denominator: 4 });
	const samples = await exportSamples(page, editor);
	let peak = 0;
	// The healthy WAV has ended by 0.1s; this window contains only the imported MIDI.
	for (let index = 9600; index < 19200; index++) peak = Math.max(peak, Math.abs(samples[index]));
	expect(peak).toBeGreaterThan(.05);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: samples.length }]);
});

function fastMidi() {
	const name = [...new TextEncoder().encode('Fast')];
	const events = [0, 255, 81, 3, 0, 195, 80, 0, 255, 88, 4, 3, 2, 24, 8,
		0, 255, 3, name.length, ...name, 0, 144, 60, 100, 165, 64, 128, 60, 0, 0, 255, 47, 0];
	return Uint8Array.from([77, 84, 104, 100, 0, 0, 0, 6, 0, 0, 0, 1, 1, 224,
		77, 84, 114, 107, 0, 0, 0, events.length, ...events]);
}
