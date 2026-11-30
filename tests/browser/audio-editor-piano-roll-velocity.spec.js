/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseNestedCommandAction, disableNativeSavePicker, downloadBytes, importFiles, openExportDialog,
	readDownloadBytes } from './audio-editor-test-helpers.js';
import { selectMidiOption } from './audio-editor-midi-controls.js';
import { parseMidiFile, writeMidiFile } from '../../src/common/editor/midi-file.ts';
import { readWavePcm } from '../helpers/read-wave-pcm.ts';
import { observeTracktionRenders } from './helpers/tracktion-render-observation.js';

test('MIDI tools live on the track header and in the piano roll grid and velocity lane', async ({ page }) => {
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	await chooseNestedCommandAction(page, editor, 'Tracks', ['Add new track', 'MIDI track (beta)']);
	const header = editor.locator('[data-track-header]').filter({ hasText: 'MIDI track (beta)' });
	const effects = header.getByRole('button', { name: 'Effects', exact: true });
	const instrument = header.getByRole('combobox', { name: 'Instrument', exact: true });
	await expect(instrument).toBeVisible();
	expect((await instrument.boundingBox()).y).toBeGreaterThan((await effects.boundingBox()).y);
	await instrument.click();
	await page.getByRole('option', { name: 'Square', exact: true }).click();
	await expect(instrument).toContainText('Square');

	await chooseNestedCommandAction(page, editor, 'Window', ['Piano roll (beta)']);
	const panel = editor.getByLabel('Piano roll (beta)', { exact: true });
	const grid = panel.locator('.kw-audio-editor__piano-roll-notes > [tabindex="0"]');
	const note = grid.locator('[data-note-id="1"]');
	const velocity = panel.getByRole('group', { name: 'Velocity lane' });
	const bar = velocity.getByRole('slider');
	await expect(panel.getByRole('button', { name: /^(Add note|Delete selected notes|Preview selected note)$/u })).toHaveCount(0);
	await grid.click({ position: { x: 100, y: 56 } });
	await expect(note).toBeVisible();
	await expect(bar).toHaveAttribute('aria-valuenow', '100');
	const start = await bar.boundingBox();
	const lane = await velocity.boundingBox();
	await page.mouse.move(start.x + start.width / 2, start.y + 2);
	await page.mouse.down();
	await page.mouse.move(start.x + start.width / 2, lane.y + lane.height * 0.75, { steps: 4 });
	await page.mouse.up();
	const field = panel.getByRole('spinbutton', { name: 'Velocity', exact: true });
	await expect(field).not.toHaveValue('100');
	await editor.getByRole('button', { name: 'Undo', exact: true }).click();
	await expect(bar).toHaveAttribute('aria-valuenow', '100');
	await bar.press('ArrowUp');
	await expect(field).toHaveValue('101');

	const gridBounds = await grid.boundingBox();
	await page.mouse.move(gridBounds.x + 60, gridBounds.y + 20);
	await page.mouse.wheel(24, 0);
	await expect.poll(async () => (await note.boundingBox()).x).toBeLessThan(start.x);
	await page.keyboard.down('Control');
	await page.mouse.wheel(0, -100);
	await page.keyboard.up('Control');
	await expect.poll(async () => {
		const [noteBounds, barBounds] = await Promise.all([note.boundingBox(), bar.boundingBox()]);
		return Math.abs(noteBounds.x - barBounds.x);
	}).toBeLessThan(1);
	await note.click({ button: 'right' });
	await expect(note).toHaveCount(0);
	await expect(bar).toHaveCount(0);

	await grid.click({ position: { x: 100, y: 56 } });
	await expect(note).toBeVisible();
	await grid.press('Delete');
	await expect(note).toHaveCount(0);
});

test('export channel maps change MIDI messages without changing project channels', async ({ page }) => {
	await disableNativeSavePicker(page);
	await observeTracktionRenders(page);
	const editor = await bootEditor(page, '/embed/en/', { showProjectBin: false });
	const notes = [1, 4].map((channel, index) => ({ id: String(channel), pitch: 60 + channel, channel, velocity: 90,
		startFrame: index * 24_000, durationFrames: 24_000 }));
	const events = [1, 4].map((channel, index) => ({ frame: 0, status: 0xb0 | channel, data: [10, index * 127] }));
	await importFiles(editor, [{ name: 'Keys.mid', mimeType: 'audio/midi', buffer: Buffer.from(writeMidiFile({
		sampleRate: 48000, tempos: [], signatures: [], tracks: [{ name: 'Keys', notes, events }],
	})) }]);
	await expect(editor).toHaveAttribute('data-clip-count', '2');
	const exportMidi = async (mapped) => {
		const downloading = page.waitForEvent('download');
		await chooseNestedCommandAction(page, editor, 'File', ['Export other', mapped ? 'Export MIDI with channel mapping' : 'Export MIDI (beta)']);
		if (mapped) {
			const dialog = page.getByRole('dialog', { name: 'MIDI export channels' });
			const first = dialog.getByRole('combobox', { name: 'Export channel for Keys (Ch 2)', exact: true });
			await expect(first).toContainText('2');
			await selectMidiOption(page, first, '7');
			await dialog.getByRole('button', { name: 'Export', exact: true }).click();
		}
		const download = await downloading;
		const result = parseMidiFile(await downloadBytes(download), { sampleRate: 48000 });
		await download.delete();
		return result.tracks.filter(track => track.notes.length);
	};
	const mapped = await exportMidi(true);
	expect(mapped.map(track => track.notes[0].channel)).toEqual([6, 4]);
	expect(mapped.map(track => track.events.find(event => event.data[0] === 10).status)).toEqual([0xb6, 0xb4]);
	const normal = await exportMidi(false);
	expect(normal.map(track => track.notes[0].channel)).toEqual([1, 4]);

	const dialog = await openExportDialog(page, editor);
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	const link = dialog.locator('[data-export-download]');
	await expect(link).toBeVisible({ timeout: 20_000 });
	const { channels } = readWavePcm(await readDownloadBytes(page, link));
	expect(await page.evaluate(() => globalThis.tracktionRenderRanges)).toEqual([{ start: 0, end: 48_000 }]);
	for (const audible of [0, 1]) {
		const start = audible * 24_000 + 6_000;
		expect(channels[audible].slice(start, start + 6_000).some(sample => Math.abs(sample) > .025)).toBe(true);
		expect(channels[1 - audible].slice(start, start + 6_000).every(sample => Math.abs(sample) < .0001)).toBe(true);
	}
});
