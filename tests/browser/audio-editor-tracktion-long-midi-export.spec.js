/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test } from './audio-editor-test-fixtures.js';
import {
	bootEditor, chooseCommandAction, chooseDropdown, chooseNestedCommandAction, collectClientErrors,
	disableNativeSavePicker, importFiles, openExportDialog, readDownloadBytes,
} from './audio-editor-test-helpers.js';
import { midiInstrument, midiInstrumentLabel, selectMidiOption } from './audio-editor-midi-controls.js';
import { writeMidiFile } from '../../src/common/editor/midi-file.ts';
import { readWavePcm } from '../helpers/read-wave-pcm.ts';

test.use({ browserCoverage: false, bypassCSP: true });

test('Tracktion exports a late FM selection with the original synth history', async ({ page }) => {
	test.setTimeout(150_000);
	const sampleRate = 48_000;
	const start = 240 * sampleRate;
	const durationFrames = 3600 * sampleRate;
	const notes = Array.from({ length: 24 }, (_, index) => ({ id: `held-${index}`, pitch: 44 + index,
		startFrame: 0, durationFrames, channel: 0, velocity: 50 }));
	notes.push({ id: 'late-note', pitch: 76, startFrame: start + 10_000, durationFrames: 18_000, channel: 0, velocity: 120 });
	const midi = writeMidiFile({ sampleRate, tempos: [], signatures: [], tracks: [{ name: 'Held organ', notes, durationFrames,
		events: [{ frame: 0, status: 0xc0, data: [19] }] }] });
	await disableNativeSavePicker(page);
	await page.addInitScript(() => {
		const Original = globalThis.Worker;
		const proof = globalThis.tracktionFmExport = { origins: [], advances: [], snapshots: [] };
		globalThis.Worker = class extends Original {
			constructor(url, options) {
				super(url, options);
				const instrument = options?.name === 'soundscaper-midi';
				const post = this.postMessage;
				this.postMessage = (message, ...args) => {
					if (instrument && Number.isInteger(message.initialFrame)) proof.origins.push(message.initialFrame);
					if (instrument && Number.isInteger(message.advanceTo)) proof.advances.push(message.advanceTo);
					if (message.request?.kind === 'renderPcm') proof.snapshots.push(message.request.start);
					return Reflect.apply(post, this, [message, ...args]);
				};
			}
		};
	});
	const errors = collectClientErrors(page);
	const editor = await bootEditor(page, '/embed/en/');
	await importFiles(editor, [{ name: 'held-organ.mid', mimeType: 'audio/midi', buffer: Buffer.from(midi) }]);
	await chooseNestedCommandAction(page, editor, 'Window', ['Piano roll (beta)']);
	const instrument = midiInstrument(editor);
	await selectMidiOption(page, instrument, 'libadlmidi');
	await expect(instrument).toContainText(midiInstrumentLabel('libadlmidi'));
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	await chooseCommandAction(page, editor, 'Select', 'Select all');
	for (const [name, frame] of [['Selection start', start], ['Selection end', start + sampleRate]]) {
		const control = editor.getByRole('group', { name, exact: true });
		await control.locator('.timecode__format-button').click();
		await page.getByRole('menuitem', { name: 'samples', exact: true }).click();
		const digits = String(frame).padStart(12, '0');
		await control.locator('.timecode-digit').first().click();
		await page.keyboard.type(digits);
		await page.keyboard.press('Enter');
		await expect(control.locator('.timecode-digit')).toHaveText([...digits]);
	}
	const dialog = await openExportDialog(page, editor);
	await chooseDropdown(page, dialog.locator('[data-export-field="output"]'), 'Current selection');
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	const link = dialog.locator('[data-export-download]');
	await expect(link).toBeVisible({ timeout: 110_000 });
	const wav = readWavePcm(await readDownloadBytes(page, link));
	expect(wav.sampleRate).toBe(sampleRate);
	expect(wav.channels[0]).toHaveLength(sampleRate);
	expect(wav.channels[0].some(sample => Math.abs(sample) > 0.002)).toBe(true);
	const { origins, advances, snapshots } = await page.evaluate(() => globalThis.tracktionFmExport);
	expect(origins.length).toBeGreaterThan(0);
	expect(origins.every(origin => origin === 0)).toBe(true);
	expect(advances.length).toBeGreaterThan(100);
	expect(snapshots).toEqual([start - 10 * sampleRate]);
	expect(errors).toEqual([]);
});
