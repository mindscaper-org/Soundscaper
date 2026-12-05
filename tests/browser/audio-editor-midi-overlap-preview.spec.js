/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test } from './audio-editor-test-fixtures.js';
import { addMidiNote, pianoRollGrid } from './audio-editor-midi-controls.js';
import { bootEditor, chooseNestedCommandAction } from './audio-editor-test-helpers.js';

test('finishing an earlier MIDI note publication keeps the newer held drag preview', async ({ page }) => {
	await page.addInitScript(() => { globalThis.__midiPublications = { entered: 0, settled: [] }; });
	await page.route(/\/midi-service-[^/]+\.js$/u, async (route) => {
		const response = await route.fetch();
		const body = await response.text();
		const factory = body.match(/([\w$]+)\s+as\s+createMidiService/u);
		expect(factory).not.toBeNull();
		const observed = body.replace(factory[0], 'observedMidiFactory as createMidiService') + `
const observedMidiFactory = (...ports) => {
	const service = ${factory[1]}(...ports);
	return {
		...service,
		async updateNotes(...args) {
			const publication = globalThis.__midiPublications;
			const ordinal = ++publication.entered;
			if (ordinal === 1) {
				await new Promise(resolve => { globalThis.__releaseMidiGate = resolve; });
			}
			const result = await service.updateNotes(...args);
			publication.settled.push(ordinal);
			return result;
		},
	};
};
`;
		await route.fulfill({ response, body: observed });
	});
	const editor = await bootEditor(page, '/embed/en/');
	await chooseNestedCommandAction(page, editor, 'Tracks', ['Add new track', 'MIDI track (beta)']);
	await chooseNestedCommandAction(page, editor, 'Window', ['Piano roll (beta)']);
	const panel = editor.getByLabel('Piano roll (beta)', { exact: true });
	const grid = pianoRollGrid(panel);
	await addMidiNote(panel);
	const note = panel.locator('.note-rect[data-note-id="1"]');
	await expect(note).toBeVisible();

	const publications = () => page.evaluate(() => globalThis.__midiPublications);
	const release = (position) => grid.dispatchEvent('mouseup', { ...position, button: 0, buttons: 0 });
	try {
		const first = await moveHeldNote(note, grid);
		await expect(note).toHaveCSS('left', '25px');
		await release(first);
		await expect.poll(publications).toEqual({ entered: 1, settled: [] });

		const second = await moveHeldNote(note, grid);
		await expect(note).toHaveCSS('left', '50px');
		await expect.poll(publications).toEqual({ entered: 1, settled: [] });
		await page.evaluate(() => globalThis.__releaseMidiGate());
		await expect.poll(publications).toEqual({ entered: 1, settled: [1] });
		await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
		await expect(note).toHaveCSS('left', '50px');

		await release(second);
		await expect.poll(publications).toEqual({ entered: 2, settled: [1, 2] });
		await expect(panel.getByRole('spinbutton', { name: 'Note start (seconds)', exact: true })).toHaveValue('0.5');
		await expect(note).toHaveCSS('left', '50px');
	} finally {
		await page.evaluate(() => globalThis.__releaseMidiGate?.());
		if (await grid.count()) await release({});
	}
});

async function moveHeldNote(note, grid) {
	await note.scrollIntoViewIfNeeded();
	const bounds = await note.boundingBox();
	if (!bounds) throw new Error('The MIDI note is not visible.');
	const clientX = bounds.x + bounds.width / 2;
	const clientY = bounds.y + bounds.height / 2;
	await note.dispatchEvent('mousedown', { button: 0, buttons: 1, clientX, clientY });
	await expect(grid).toHaveCSS('cursor', 'grabbing');

	// Send the held move and release to the grid so queued Chromium input cannot skip a gesture phase.
	const position = { clientX: clientX + 26, clientY };
	await grid.dispatchEvent('mousemove', { ...position, button: 0, buttons: 1 });
	return position;
}
