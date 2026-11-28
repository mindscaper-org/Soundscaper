/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { Page } from 'playwright-core';

import { legacySoundscaperArchive } from '../../native/soundscaper-tracktion/tests/legacy_project_fixture.ts';

export async function verifyTracktionProjectLibrary(page: Page, databasePath: string): Promise<void> {
	const editor = page.locator('#kw-audio-editor-design-system[data-audio-editor-bound="true"]');
	const settled = editor.and(page.locator(':not([data-project-activation-pending])'));
	const saved = settled.locator('[data-save-state][data-state="saved"]');
	const title = editor.locator('[data-project-name]');
	const projectManagement = async (command: string) => {
		const file = editor.getByRole('menubar', { name: 'Application menu', exact: true }).getByRole('menuitem', { name: 'File', exact: true });
		await page.mouse.move(1, 1);
		await file.press('Enter');
		const management = page.getByRole('menu', { name: 'File', exact: true }).getByRole('menuitem', { name: /^Project management(?:\s|$)/u });
		await management.press('ArrowRight');
		await management.getByRole('menu').getByRole('menuitem', { name: command, exact: true }).click();
	};
	await saved.waitFor();
	const archive = await legacySoundscaperArchive({ automation: 'hold', durationFrames: 192_000 });
	await editor.locator('[data-aup4-input]').setInputFiles({ name: 'Saved session.sscape', mimeType: 'application/zip',
		buffer: Buffer.from(await archive.arrayBuffer()) });
	const clip = editor.getByText('<Lead>', { exact: true }).first();
	await clip.waitFor();
	await saved.waitFor();
	const originalId = await editor.getAttribute('data-project-id');
	assert.ok(originalId);

	await projectManagement('Rename project');
	const rename = page.getByRole('dialog', { name: 'Rename project', exact: true });
	await rename.getByRole('textbox').fill('Stored mix');
	await rename.getByRole('button', { name: 'Save name', exact: true }).click();
	const renamed = title.and(page.getByText('Stored mix', { exact: true }));
	await renamed.waitFor();
	await saved.waitFor();
	const library = await readFile(databasePath);
	assert.ok(library.includes('Stored mix'), 'The new revision was published to the main process SQLite library');

	await page.reload();
	await renamed.waitFor();
	await clip.waitFor();
	await saved.waitFor();
	assert.equal(await editor.getAttribute('data-project-id'), originalId);

	await projectManagement('Recover a project');
	const recovery = page.getByRole('dialog', { name: 'Project recovery', exact: true });
	await recovery.getByRole('combobox', { name: 'Project to recover', exact: true }).selectOption(originalId);
	const versions = recovery.getByRole('combobox', { name: 'Saved version', exact: true });
	await versions.getByText('Revision 0 — Ready to recover', { exact: true }).waitFor({ state: 'attached' });
	await versions.selectOption({ label: 'Revision 0 — Ready to recover' });
	await recovery.getByRole('button', { name: 'Recover as a new project', exact: true }).click();
	await recovery.waitFor({ state: 'hidden' });
	await saved.waitFor();
	const recoveredId = await editor.getAttribute('data-project-id');
	assert.ok(recoveredId && recoveredId !== originalId);
	await clip.waitFor();
	assert.ok((await readFile(databasePath)).includes(recoveredId), 'The recovered copy has its own durable project row');

	const play = editor.getByRole('button', { name: 'Play', exact: true });
	await play.click();
	await editor.getByRole('button', { name: 'Pause', exact: true }).waitFor();
	await page.waitForFunction(() => Number(document.querySelector('[data-playhead]')?.getAttribute('aria-valuenow')) > 480);
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();
	await play.waitFor();
}
