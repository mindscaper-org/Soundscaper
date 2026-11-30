/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test, toneA } from './audio-editor-test-fixtures.js';
import { addMidiNote, midiInstrument, midiInstrumentLabel, selectMidiOption } from './audio-editor-midi-controls.js';
import { bootEditor, chooseNestedCommandAction, clipByName, disableNativeSavePicker, importFiles } from './audio-editor-test-helpers.js';
import { exportSamples } from './helpers/round2-audio-export.js';
import { installTracktionListeningCapture } from './helpers/tracktion-listening-capture.js';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';
import { writeMidiFile } from '../../src/common/editor/midi-file.ts';

test.use({ bypassCSP: true });

test('moving a MIDI clip onto an audio track retains piano-roll editing and its instrument', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	const editor = await bootEditor(page, '/embed/en/');
	await importFiles(editor, [toneA]);
	await chooseNestedCommandAction(page, editor, 'Tracks', ['Add new track', 'MIDI track (beta)']);
	await chooseNestedCommandAction(page, editor, 'Window', ['Piano roll (beta)']);
	const panel = editor.getByLabel('Piano roll (beta)', { exact: true });
	await addMidiNote(panel);
	const instrument = midiInstrument(editor);
	await selectMidiOption(page, instrument, 'square');
	await expect(instrument).toContainText(midiInstrumentLabel('square'));
	await clipByName(editor, 'MIDI track (beta)').click({ button: 'right', position: { x: 32, y: 10 } });
	const move = page.getByRole('menuitem', { name: /^Move to track \(preserve time\)/u });
	await move.hover();
	await move.getByRole('menuitem').first().click();
	await expect(instrument).toContainText(midiInstrumentLabel('square'));
	const pitch = panel.getByRole('spinbutton', { name: 'Pitch (MIDI number)', exact: true });
	await pitch.fill('67');
	await pitch.press('Enter');
	await expect(pitch).toHaveValue('67');
});

test('importing MIDI into Project Bin keeps it off the timeline until placement', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 1000 });
	const editor = await bootEditor(page, '/embed/en/');
	await importFiles(editor, [toneA]);
	await chooseNestedCommandAction(page, editor, 'Window', ['Project bin']);
	await editor.getByLabel('Add audio to Project bin', { exact: true }).setInputFiles({
		name: 'quarter-note.mid', mimeType: 'audio/midi',
		buffer: Buffer.from('4d546864000000060000000101e04d54726b0000001400ff510307a12000903c648360803c0000ff2f00', 'hex'),
	});
	const card = editor.getByRole('listitem', { name: /^Project bin:/u });
	await expect(card).toHaveCount(1);
	await expect(editor.locator('[data-clip-id]')).toHaveCount(1);
	await card.getByRole('button', { name: /^Add to timeline:/u }).click();
	await chooseNestedCommandAction(page, editor, 'Window', ['Piano roll (beta)']);
	const panel = editor.getByLabel('Piano roll (beta)', { exact: true });
	await selectMidiOption(page, panel.getByRole('combobox', { name: 'Selected note', exact: true }), 1);
	await expect(panel.getByRole('spinbutton', { name: 'Pitch (MIDI number)', exact: true })).toHaveValue('60');
});

test('MIDI with tempo changes placed from Project Bin plays and exports through Tracktion', async ({ page }) => {
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	await installTracktionListeningCapture(page);
	const editor = await bootEditor(page, '/embed/en/');
	await editor.getByLabel('Add audio to Project bin', { exact: true }).setInputFiles({
		name: 'bin-note.mid', mimeType: 'audio/midi',
		buffer: Buffer.from(writeMidiFile({ sampleRate: 48_000, signatures: [], tempos: [{ frame: 0, bpm: 120 }, { frame: 12_000, bpm: 60 }],
			tracks: [{ name: 'Bin note', durationFrames: 24_000,
				notes: [{ id: 'a', pitch: 69, startFrame: 0, durationFrames: 24_000, channel: 0, velocity: 100 }] }] })),
	});
	const card = editor.getByRole('listitem', { name: /^Project bin:/u });
	await expect(card).toHaveCount(1);
	await expect(editor).toHaveAttribute('data-clip-count', '0');
	await card.getByRole('button', { name: /^Add to timeline:/u }).click();
	await expect(editor).toHaveAttribute('data-clip-count', '1');
	const audible = pcm => pcm.some(sample => Math.abs(sample) > .025);
	const samples = await exportSamples(page, editor);
	expect(audible(samples)).toBe(true);
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: samples.length }]);
	await editor.getByRole('slider', { name: 'Playhead', exact: true }).press('Home');
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.evaluate(() => globalThis.__tracktionListening.streams[0]?.length ?? 0)).toBeGreaterThan(8_000);
	expect(audible(await page.evaluate(() => globalThis.__tracktionListening.streams[0].slice(0, 8_000)))).toBe(true);
});
