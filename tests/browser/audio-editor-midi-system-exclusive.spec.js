/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test } from './audio-editor-test-fixtures.js';
import { midiInstrument, selectMidiOption } from './audio-editor-midi-controls.js';
import { bootEditor, chooseNestedCommandAction, clipByName, disableNativeSavePicker, downloadBytes, importFiles } from './audio-editor-test-helpers.js';
import { exportSamples } from './helpers/round2-audio-export.js';
import { parseMidiFile, writeMidiFile } from '../../src/common/editor/midi-file.ts';

test('a MIDI file with complete and multipart System Exclusive plays and exports its notes and setup', async ({ page }) => {
	await disableNativeSavePicker(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	const events = [
		{ frame: 0, status: 0xf0, data: [0x7e, 0x7f, 0x09, 0x01, 0xf7] },
		{ frame: 2_400, status: 0xf0, data: [0x7d, 0x04, 0x05] },
		{ frame: 4_800, status: 0xf7, data: [0x06, 0xf7] },
	];
	const buffer = Buffer.from(writeMidiFile({ sampleRate: 48_000, tempos: [], signatures: [], tracks: [{
		name: 'System Exclusive setup', durationFrames: 48_000, events,
		notes: [{ id: 'key', pitch: 69, channel: 0, velocity: 100, startFrame: 9_600, durationFrames: 36_000 }],
	}] }));
	await importFiles(editor, [{ name: 'System Exclusive setup.mid', mimeType: 'audio/midi', buffer }]);
	await clipByName(editor, 'System Exclusive setup').click();
	await chooseNestedCommandAction(page, editor, 'Window', ['Piano roll (beta)']);
	await selectMidiOption(page, midiInstrument(editor), 'sine');
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');

	const pcm = await exportSamples(page, editor);
	expect(pcm.slice(15_000, 36_000).reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0)).toBeGreaterThan(.01);
	await editor.getByRole('slider', { name: 'Playhead', exact: true }).press('Home');
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect(editor.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();

	const downloading = page.waitForEvent('download');
	await chooseNestedCommandAction(page, editor, 'File', ['Export other', 'Export MIDI (beta)']);
	const download = await downloading;
	const midi = parseMidiFile(Buffer.from(await downloadBytes(download)), { sampleRate: 48_000 });
	await download.delete();
	const system = midi.tracks.flatMap(track => track.events?.filter(event => event.status === 0xf0 || event.status === 0xf7) ?? []);
	expect(system).toEqual(events);
});
