/* SPDX-License-Identifier: AGPL-3.0-only */

import { createWavFixture, expect, test } from './audio-editor-test-fixtures.js';
import { bootEditor, clipByName, importFiles, openClipProperties } from './audio-editor-test-helpers.js';
import { readClipGain, setClipGain } from './audio-editor-clip-settings-test-helpers.js';
import { persistedProject } from './helpers/complex-editing-workflows.js';

for (const [channelCount, duration] of [[16, 1]]) test(`Peak normalization accepts ${channelCount} channels lasting ${duration} seconds`, async ({ page }) => {
	const editor = await bootEditor(page, '/embed/en/');
	await importFiles(editor, [createWavFixture({ name: 'peak-normalize.wav', duration, frequency: 523, channelCount })]);
	const clip = clipByName(editor, 'peak-normalize.wav');
	const projectId = await editor.getAttribute('data-project-id');
	const clipId = await clip.getAttribute('data-clip-id');
	const properties = await openClipProperties(page, editor, clip, { additional: false });
	await setClipGain(properties, -20);
	await expect.poll(async () => (await persistedProject(page, projectId))?.clips.find(item => item.id === clipId)?.gain).toBeCloseTo(0.1);
	await clip.click({ button: 'right' });
	await page.getByRole('menuitem', { name: 'Normalize to −1 dBFS', exact: true }).press('Enter');
	const expectedGain = 10 ** (-1 / 20) / 0.35;
	await expect.poll(async () => (await persistedProject(page, projectId))?.clips.find(item => item.id === clipId)?.gain,
		{ timeout: 15_000 }).toBeCloseTo(expectedGain);
	expect(await readClipGain(properties)).toBeCloseTo(20 * Math.log10(expectedGain), 1);
});
