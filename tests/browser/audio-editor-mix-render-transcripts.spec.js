/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test, createWavFixture } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseCommandAction, clipByName, importFiles } from './audio-editor-test-helpers.js';
import { completeMilestone7Run, installMilestone7LocalAssistanceFixture, milestone7FixtureSnapshot } from './helpers/milestone-7-local-assistance.js';

test('Mix & Render carries the editable transcript onto the rendered clip', async ({ page }) => {
	test.setTimeout(120_000);
	await installMilestone7LocalAssistanceFixture(page, [], { transcriptWordTiming: true });
	const editor = await bootEditor(page, '/en/');
	await importFiles(editor, [createWavFixture({ name: 'Interview.wav', duration: 4, channelCount: 1 })]);
	await chooseCommandAction(page, editor, 'Edit', 'Transcript-based editing');
	page.on('dialog', dialog => { void dialog.accept(); });
	await editor.getByRole('button', { name: 'Generate transcript', exact: true }).click();
	await expect.poll(async () => (await milestone7FixtureSnapshot(page)).progressEvents).toBe(1);
	await completeMilestone7Run(page);
	const transcript = editor.getByRole('textbox', { name: 'Transcript', exact: true });
	await expect(transcript.getByText('Launch', { exact: true })).toBeVisible();

	await clipByName(editor, 'Interview.wav').first().getByText('Interview.wav', { exact: true }).click();
	await chooseCommandAction(page, editor, 'Tracks', 'Mix & Render');
	const dialog = page.getByRole('dialog', { name: 'Mix & Render', exact: true });
	await dialog.getByRole('button', { name: 'Mix & Render', exact: true }).click();
	await expect(dialog).toBeHidden();
	await expect(transcript.getByText('Launch', { exact: true })).toBeVisible();
	await transcript.getByText('Launch', { exact: true }).dblclick();
	await transcript.press('Backspace');
	await expect(transcript.getByText('Launch', { exact: true })).toHaveCount(0);
	await transcript.press('ControlOrMeta+z');
	await expect(transcript.getByText('Launch', { exact: true })).toBeVisible();
	expect((await milestone7FixtureSnapshot(page)).progressEvents).toBe(1);
});
