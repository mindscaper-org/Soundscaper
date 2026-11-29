/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, test } from './audio-editor-test-fixtures.js';
import {
	bootEditor,
	chooseFileAction,
	chooseNestedCommandAction,
	collectClientErrors,
	commitInput,
	resolveBrowserProductTestUrl,
	waitForEditor,
	waitForProjectActivation,
} from './audio-editor-test-helpers.js';
import { installDesktopProjectLibrary } from './helpers/soundscaper-desktop-project-library-host.js';
import { SOUNDSCAPER_DATABASE_NAME } from './helpers/editor-databases.js';
import { SUBPROJECT_LIBRARY_SETTING } from '../../src/common/editor/subproject-library-setting.ts';

test('uses the desktop project library for create, edit, reopen, duplicate, and delete', async ({ page }) => {
	test.setTimeout(90_000);
	const errors = collectClientErrors(page);
	await page.addInitScript(installDesktopProjectLibrary);
	let editor = await bootEditor(page, '/embed/en/');
	const originalId = await editor.getAttribute('data-project-id');
	expect(originalId).toBeTruthy();
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');

	await chooseNestedCommandAction(page, editor, 'File', ['Project management', 'Rename project']);
	const rename = page.getByRole('dialog', { name: 'Rename project', exact: true });
	await commitInput(rename.locator('[data-project-name-input] input'), 'Desktop original');
	await rename.getByRole('button', { name: 'Save name', exact: true }).click();
	await expect(editor.locator('[data-project-name]')).toHaveText('Desktop original');
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	const afterRename = await desktopSnapshot(page);
	expect(afterRename.projects).toEqual([{ id: originalId, title: 'Desktop original', revision: 1 }]);
	expect(afterRename.calls).toContain('finishPublication');

	await page.goto(resolveBrowserProductTestUrl('/embed/en/'));
	editor = await waitForEditor(page);
	await expect(editor).toHaveAttribute('data-project-id', originalId);
	await expect(editor.locator('[data-project-name]')).toHaveText('Desktop original');
	await chooseNestedCommandAction(page, editor, 'File', ['Project management', 'Duplicate project']);
	await expect(editor.locator('[data-project-name]')).toHaveText('Desktop original copy');
	const copyId = await editor.getAttribute('data-project-id');
	expect(copyId).toBeTruthy();
	expect(copyId).not.toBe(originalId);
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');

	await chooseNestedCommandAction(page, editor, 'File', ['Project management', 'Delete project']);
	const confirm = page.getByRole('dialog', { name: 'Delete this project?' });
	await confirm.getByRole('button', { name: 'Delete permanently' }).click();
	await expect(confirm).toBeHidden();
	await expect(editor).not.toHaveAttribute('data-project-id', copyId);
	const final = await desktopSnapshot(page);
	expect(final.projects).toContainEqual({ id: originalId, title: 'Desktop original', revision: 1 });
	expect(final.projects.some(({ id }) => id === copyId)).toBe(false);
	expect(final.calls).toContain('duplicateProject');
	expect(final.calls).toContain('deleteProject');
	expect(errors).toEqual([]);
});

test('clearing local editor data preserves the desktop project library’s link identity', async ({ page }) => {
	await page.addInitScript(installDesktopProjectLibrary);
	const editor = await bootEditor(page, '/embed/en/');
	const originalId = await editor.getAttribute('data-project-id');
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	await chooseFileAction(page, editor, 'Subprojects');
	const subprojects = page.getByRole('dialog', { name: 'Subprojects', exact: true });
	const libraryIdentity = () => page.evaluate(({ databaseName, key }) => new Promise((resolve, reject) => {
		const open = indexedDB.open(databaseName);
		open.onerror = () => reject(open.error);
		open.onsuccess = () => {
			const database = open.result;
			const get = database.transaction('settings', 'readonly').objectStore('settings').get(key);
			get.onerror = () => { database.close(); reject(get.error); };
			get.onsuccess = () => { database.close(); resolve(get.result?.value ?? null); };
		};
	}), { databaseName: SOUNDSCAPER_DATABASE_NAME, key: SUBPROJECT_LIBRARY_SETTING });
	await expect.poll(libraryIdentity).toMatch(/^library-/u);
	const before = await libraryIdentity();
	await subprojects.getByRole('button', { name: 'Close', exact: true }).last().click();
	await chooseNestedCommandAction(page, editor, 'File', ['Project management', 'Clear all local editor data']);
	const confirmation = page.getByRole('dialog', { name: 'Clear all local editor data', exact: true });
	await confirmation.getByRole('button', { name: 'Clear all local editor data', exact: true }).click();
	await expect(confirmation).toBeHidden();
	await expect(editor).not.toHaveAttribute('data-project-id', originalId);
	await waitForProjectActivation(editor);
	await expect.poll(libraryIdentity).toBe(before);
	const desktop = await desktopSnapshot(page);
	expect(desktop.projects.some(project => project.id === originalId)).toBe(true);
});

test('adopts projects saved by the Tracktion desktop editor before it had the native library', async ({ page }) => {
	await page.addInitScript(installDesktopProjectLibrary, { connectOnNextLoad: true });
	let editor = await bootEditor(page, '/embed/en/');
	const originalId = await editor.getAttribute('data-project-id');
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');
	await chooseNestedCommandAction(page, editor, 'File', ['Project management', 'Rename project']);
	const rename = page.getByRole('dialog', { name: 'Rename project', exact: true });
	await commitInput(rename.locator('[data-project-name-input] input'), 'Stored before the desktop library');
	await rename.getByRole('button', { name: 'Save name', exact: true }).click();
	await expect(editor.locator('[data-project-name]')).toHaveText('Stored before the desktop library');
	await expect(editor.locator('[data-save-state]')).toHaveAttribute('data-state', 'saved');

	await page.reload();
	editor = await waitForEditor(page);
	await expect(editor).toHaveAttribute('data-project-id', originalId);
	await expect(editor.locator('[data-project-name]')).toHaveText('Stored before the desktop library');
	expect((await desktopSnapshot(page)).projects).toContainEqual({ id: originalId, title: 'Stored before the desktop library', revision: 1 });
});

async function desktopSnapshot(page) {
	return page.evaluate(() => globalThis.__soundscaperDesktopProjectLibraryFixture.snapshot());
}
