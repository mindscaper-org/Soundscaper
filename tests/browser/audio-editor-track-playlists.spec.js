/* SPDX-License-Identifier: AGPL-3.0-only */

import { chooseTrackMenuAction } from './helpers/track-menu.js';
import { expect, test, toneA } from './audio-editor-test-fixtures.js';
import { pianoRoll, addMidiNote, midiInstrument, midiInstrumentLabel, selectMidiOption, expectMidiOptionCount } from './audio-editor-midi-controls.js';
import { bootEditor, chooseNestedCommandAction, clipByName, collectClientErrors, importFiles,
	openNestedCommandMenu, getMenuItem, openEffectsForTrack, addRackEffect, closeEffectsPanel,
	waitForEditor, waitForProjectActivation } from './audio-editor-test-helpers.js';

async function openPlaylists(page, editor) {
	await chooseNestedCommandAction(page, editor, 'Tracks', ['Track playlists']);
	const dialog = page.getByRole('dialog', { name: 'Track playlists', exact: true });
	await expect(dialog).toBeVisible();
	return dialog;
}

test('track playlists preserve edits, undo switches, rename and persist across reloads', async ({ page }) => {
	const errors = collectClientErrors(page);
	let editor = await bootEditor(page, '/embed/en/');
	await expect(page.getByRole('dialog', { name: 'Track playlists', exact: true })).toHaveCount(0);
	await importFiles(editor, [toneA]);
	const effects = await openEffectsForTrack(editor, await editor.locator('[data-track-row]').count() - 1);
	await addRackEffect(page, effects, 'track', 'Feedback delay');
	await page.getByRole('dialog', { name: 'Feedback delay', exact: true }).getByRole('button', { name: 'Close', exact: true }).click();
	await closeEffectsPanel(effects);
	await clipByName(editor, toneA.name).getByText(toneA.name, { exact: true }).click();
	let dialog = await openPlaylists(page, editor);
	await dialog.getByRole('textbox', { name: 'Playlist name', exact: true }).fill('Dialogue edit');
	await dialog.getByRole('button', { name: 'Duplicate current playlist', exact: true }).click();
	await expect(dialog.getByRole('option', { name: 'Dialogue edit (active)', exact: true })).toHaveCount(1);
	await expect(dialog.getByRole('button', { name: 'Delete playlist', exact: true })).toBeDisabled();
	await dialog.getByRole('button', { name: 'Close', exact: true }).filter({ hasText: 'Close' }).click();
	await clipByName(editor, toneA.name).getByText(toneA.name, { exact: true }).click();
	await page.keyboard.press('Delete');
	await expect(clipByName(editor, toneA.name)).toHaveCount(0);
	dialog = await openPlaylists(page, editor);
	await dialog.getByRole('listbox', { name: 'Playlists', exact: true }).selectOption({ label: 'Original' });
	await dialog.getByRole('button', { name: 'Activate playlist', exact: true }).click();
	await expect(clipByName(editor, toneA.name)).toHaveCount(1);
	await dialog.getByRole('button', { name: 'Close', exact: true }).filter({ hasText: 'Close' }).click();
	await chooseNestedCommandAction(page, editor, 'Tracks', ['Freeze', 'Freeze track']);
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	const tracks = await openNestedCommandMenu(page, editor, 'Tracks', []);
	await expect(getMenuItem(tracks, 'Freeze (fresh)')).toBeVisible();
	await page.keyboard.press('Escape');
	await chooseNestedCommandAction(page, editor, 'Tracks', ['Freeze', 'Unfreeze track']);
	dialog = await openPlaylists(page, editor);
	await dialog.getByRole('listbox', { name: 'Playlists', exact: true }).selectOption({ label: 'Dialogue edit' });
	await dialog.getByRole('button', { name: 'Activate playlist', exact: true }).click();
	await expect(clipByName(editor, toneA.name)).toHaveCount(0);
	await dialog.getByRole('listbox', { name: 'Playlists', exact: true }).selectOption({ label: 'Original' });
	await dialog.getByRole('button', { name: 'Activate playlist', exact: true }).click();
	await dialog.getByRole('button', { name: 'Close', exact: true }).filter({ hasText: 'Close' }).click();
	await page.keyboard.press('ControlOrMeta+z');
	await expect(clipByName(editor, toneA.name)).toHaveCount(0);
	await page.keyboard.press('ControlOrMeta+Shift+z');
	await expect(clipByName(editor, toneA.name)).toHaveCount(1);
	dialog = await openPlaylists(page, editor);
	await dialog.getByRole('listbox', { name: 'Playlists', exact: true }).selectOption({ label: 'Dialogue edit' });
	await dialog.getByRole('textbox', { name: 'Playlist name', exact: true }).fill('Short cut');
	await dialog.getByRole('button', { name: 'Rename playlist', exact: true }).click();
	await expect(dialog.getByRole('option', { name: 'Short cut', exact: true })).toHaveCount(1);
	await dialog.getByRole('button', { name: 'Close', exact: true }).filter({ hasText: 'Close' }).click();
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	await page.reload();
	editor = await waitForEditor(page);
	await waitForProjectActivation(editor);
	await clipByName(editor, toneA.name).getByText(toneA.name, { exact: true }).click();
	dialog = await openPlaylists(page, editor);
	await dialog.getByRole('listbox', { name: 'Playlists', exact: true }).selectOption({ label: 'Short cut' });
	await dialog.getByRole('button', { name: 'Activate playlist', exact: true }).click();
	await expect(clipByName(editor, toneA.name)).toHaveCount(0);
	await dialog.getByRole('listbox', { name: 'Playlists', exact: true }).selectOption({ label: 'Original' });
	await dialog.getByRole('button', { name: 'Activate playlist', exact: true }).click();
	await expect(clipByName(editor, toneA.name)).toHaveCount(1);
	await dialog.getByRole('listbox', { name: 'Playlists', exact: true }).selectOption({ label: 'Short cut' });
	await dialog.getByRole('button', { name: 'Delete playlist', exact: true }).click();
	await expect(dialog.getByRole('option', { name: 'Short cut', exact: true })).toHaveCount(0);
	await dialog.getByRole('textbox', { name: 'Playlist name', exact: true }).fill('New recording');
	await dialog.getByRole('button', { name: 'Create empty playlist', exact: true }).click();
	await expect(clipByName(editor, toneA.name)).toHaveCount(0);
	await dialog.getByRole('listbox', { name: 'Playlists', exact: true }).selectOption({ label: 'Original' });
	await dialog.getByRole('button', { name: 'Activate playlist', exact: true }).click();
	await expect(clipByName(editor, toneA.name)).toHaveCount(1);
	await dialog.getByRole('button', { name: 'Close', exact: true }).filter({ hasText: 'Close' }).click();
	expect(errors).toEqual([]);
});

test('a restored MIDI playlist uses the instrument currently assigned to its track', async ({ page }) => {
	await page.addInitScript(() => {
		const OriginalWorker = globalThis.Worker;
		globalThis.__playlistMidiInstruments = [];
		globalThis.Worker = class extends OriginalWorker {
			constructor(url, options) { super(url, options); this.midi = options?.name === 'soundscaper-midi'; }
			postMessage(message, options) {
				if (this.midi && message.instrument) globalThis.__playlistMidiInstruments.push(message.instrument);
				super.postMessage(message, options);
			}
		};
	});
	const errors = collectClientErrors(page), editor = await bootEditor(page, '/embed/en/');
	await chooseNestedCommandAction(page, editor, 'Tracks', ['Add new track', 'MIDI track (beta)']);
	await chooseNestedCommandAction(page, editor, 'Window', ['Piano roll (beta)']);
	await addMidiNote(pianoRoll(editor));
	await expectMidiOptionCount(page, editor.getByRole('combobox', { name: 'Selected note', exact: true }), 2);
	let dialog = await openPlaylists(page, editor);
	await dialog.getByRole('textbox', { name: 'Playlist name', exact: true }).fill('Second take');
	await dialog.getByRole('button', { name: 'Duplicate current playlist', exact: true }).click();
	await dialog.getByRole('button', { name: 'Close', exact: true }).filter({ hasText: 'Close' }).click();
	const instrument = midiInstrument(editor);
	await selectMidiOption(page, instrument, 'square');
	await expect(instrument).toContainText(midiInstrumentLabel('square'));
	dialog = await openPlaylists(page, editor);
	await dialog.getByRole('listbox', { name: 'Playlists', exact: true }).selectOption({ label: 'Original' });
	await dialog.getByRole('button', { name: 'Activate playlist', exact: true }).click();
	await dialog.getByRole('button', { name: 'Close', exact: true }).filter({ hasText: 'Close' }).click();
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.evaluate(() => globalThis.__playlistMidiInstruments.at(-1))).toBe('square');
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();
	expect(errors).toEqual([]);
});


test('stereo channel splitting refuses saved playlists and leaves both alternatives available', async ({ page }) => {
	const editor = await bootEditor(page, '/embed/en/');
	await importFiles(editor, [toneA]);
	const clip = clipByName(editor, toneA.name);
	await clip.locator('.clip-header').click();
	let dialog = await openPlaylists(page, editor);
	await dialog.getByRole('textbox', { name: 'Playlist name', exact: true }).fill('Alternate take');
	await dialog.getByRole('button', { name: 'Duplicate current playlist', exact: true }).click();
	await dialog.getByRole('button', { name: 'Close', exact: true }).filter({ hasText: 'Close' }).click();
	const trackCount = await editor.locator('[data-track-row]').count();
	const row = clip.locator('xpath=ancestor::div[@data-track-row][1]');
	await chooseTrackMenuAction(page, editor, row, ['Track channels', 'Split stereo to left/right mono']);
	await expect(editor.getByRole('alert')).toContainText('remove the track’s playlists');
	await expect(editor.locator('[data-track-row]')).toHaveCount(trackCount);
	await expect(clip).toHaveCount(1);
	dialog = await openPlaylists(page, editor);
	await expect(dialog.getByRole('option', { name: 'Original', exact: true })).toHaveCount(1);
	await expect(dialog.getByRole('option', { name: 'Alternate take (active)', exact: true })).toHaveCount(1);
	await dialog.getByRole('listbox', { name: 'Playlists', exact: true }).selectOption({ label: 'Original' });
	await dialog.getByRole('button', { name: 'Activate playlist', exact: true }).click();
	await expect(clip).toHaveCount(1);
});
