/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import electron from 'electron';
import { _electron, type ElectronApplication, type Locator, type Page } from 'playwright-core';

import { legacySoundscaperArchive } from '../native/soundscaper-tracktion/tests/legacy_project_fixture.ts';
import { withScapeProjectInput } from '../src/common/editor/scape-project-input.ts';

const target = resolve(process.argv[2] ?? '.desktop-build/app');
const useProductionProfile = process.argv[3] === '--production-profile';
const originalCheckout = process.argv[4] && resolve(process.argv[4]);
if ((useProductionProfile && process.platform !== 'linux') || (originalCheckout && !useProductionProfile)) {
	throw new Error('The production and upgrade fixtures require Linux XDG isolation.');
}
const scratch = await mkdtemp(join(tmpdir(), 'scape-save-'));
const inheritedEnv = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
const env: Record<string, string> = { ...inheritedEnv, XDG_CONFIG_HOME: join(scratch, 'config'), XDG_DATA_HOME: join(scratch, 'data'),
	XDG_CACHE_HOME: join(scratch, 'cache'), XDG_STATE_HOME: join(scratch, 'state'), XDG_PROJECTS_DIR: join(scratch, 'projects') };
delete env.ELECTRON_RUN_AS_NODE;
const profile = useProductionProfile ? join(scratch, 'config', 'Soundscaper') : join(scratch, 'profile');
const association = join(profile, 'project-file-associations.json');
const original = join(scratch, 'Original mix.sscape');
const alternate = join(scratch, 'Alternate mix.sscape');
const launch = (...paths: string[]) => _electron.launch({ executablePath: String(electron), env,
	args: [target, ...(useProductionProfile ? [] : [`--user-data-dir=${profile}`]), ...paths] });

let app: ElectronApplication | undefined;
try {
	const archive = await legacySoundscaperArchive({ title: 'Original mix' });
	await writeFile(original, new Uint8Array(await archive.arrayBuffer()));
	app = originalCheckout
		? await _electron.launch({ executablePath: String(electron), env, cwd: originalCheckout, args: [join(originalCheckout, '.desktop-build/app'), original] })
		: await launch(original);
	let page = await app.firstWindow();
	await activeTitle(page, 'Original mix');
	// A browser download must never accidentally satisfy the native save test.
	await page.evaluate(() => Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }));
	await chooseDestination(app, null);
	await renameProject(page, 'First edit');
	assert.equal(await archiveTitle(original), 'Original mix', 'The default desktop saving preference leaves the opened file untouched.');
	await fileCommand(page, 'save-project');
	await waitForArchiveTitle(original, 'First edit');
	assert.equal(await pickerCalls(app), 0, 'Save reused the opened file.');
	await waitForAssociation(original);
	await app.close();
	app = await launch();
	page = await app.firstWindow();
	await activeTitle(page, 'First edit');
	await chooseDestination(app, null);
	await renameProject(page, 'After restart');
	await fileCommand(page, 'save-project');
	await waitForArchiveTitle(original, 'After restart');
	assert.equal(await pickerCalls(app), 0, 'The exact original was recovered after restart.');

	await chooseDestination(app, alternate);
	await fileCommand(page, 'file-save-as');
	await waitForArchiveTitle(alternate, 'After restart');
	await waitForAssociation(alternate);
	assert.equal(await pickerCalls(app), 1);
	await renameProject(page, 'Alternate edit');
	await fileCommand(page, 'save-project');
	await waitForArchiveTitle(alternate, 'Alternate edit');
	assert.equal(await archiveTitle(original), 'After restart', 'Save As left the former original intact.');
	assert.equal(await pickerCalls(app), 1, 'Save now targets the file chosen by Save As.');

	await renameProject(page, 'Keep editing');
	await installClosePrompt(app, 2);
	await app.evaluate(({ BrowserWindow }) => {
		const window = BrowserWindow.getAllWindows()[0];
		window?.close();
		window?.close();
	});
	await expectClosePrompt(app, 'Keep editing');
	await answerClosePrompt(app);
	await activeTitle(page, 'Keep editing');
	assert.equal(await archiveTitle(alternate), 'Alternate edit', 'Cancel left the last saved archive in place.');
	await renameProject(page, 'Save on quit');
	await installClosePrompt(app, 0);
	await closeApplication(app, 'quit', 'Save on quit');
	app = undefined;
	assert.equal(await archiveTitle(alternate), 'Save on quit', 'Quit waited for the changed project file to publish.');
	await waitForAssociation(alternate);
	app = await launch();
	page = await app.firstWindow();
	await activeTitle(page, 'Save on quit');

	const externalChange = 'A different process replaced the file.';
	await writeFile(alternate, externalChange);
	await chooseDestination(app, null);
	await renameProject(page, 'Unsaved editor change');
	await fileCommand(page, 'save-project');
	await poll(async () => await pickerCalls(app!) === 1, 'Saving a replaced file did not ask for a new destination.');
	assert.equal(await readFile(alternate, 'utf8'), externalChange);
	await installClosePrompt(app, 0);
	await requestApplicationClose(app, 'quit');
	await expectClosePrompt(app, 'Unsaved editor change');
	await answerClosePrompt(app);
	await poll(async () => await pickerCalls(app!) === 2, 'Save on quit did not offer a new destination for the replaced file.');
	await activeTitle(page, 'Unsaved editor change');
	assert.equal(await readFile(alternate, 'utf8'), externalChange, 'Canceling the Save on quit destination preserved the replacement.');
	await renameProject(page, 'Discard this edit');
	await installClosePrompt(app, 1);
	await closeApplication(app, 'window-close', 'Discard this edit');
	app = undefined;
	assert.equal(await readFile(alternate, 'utf8'), externalChange, 'Discard left the externally replaced file in place.');
	console.log('Save retained the original across restart. Save As, Cancel, Save on quit and Discard preserved the correct archive.');
} finally {
	try {
		if (app) {
			await app.evaluate(({ app }) => { setImmediate(() => app.exit()); }).catch(() => undefined);
			await app.close();
		}
	}
	finally { await rm(scratch, { recursive: true, force: true }); }
}

function activeTitle(page: Page, title: string) {
	return page.locator('#kw-audio-editor-design-system:not([data-project-activation-pending]) [data-project-name]')
		.and(page.getByText(title, { exact: true })).waitFor();
}

async function chooseDestination(app: ElectronApplication, path: string | null): Promise<void> {
	await app.evaluate(({ dialog }, path) => {
		const fixture = { calls: 0 };
		Object.assign(globalThis, { tracktionSaveFixture: fixture });
		dialog.showSaveDialog = async () => { fixture.calls += 1; return { canceled: path === null, filePath: path ?? '' }; };
	}, path);
}

function pickerCalls(app: ElectronApplication): Promise<number> {
	return app.evaluate(() => (globalThis as typeof globalThis & { tracktionSaveFixture: { calls: number } }).tracktionSaveFixture.calls);
}

interface CapturedClosePrompt {
	readonly message: string;
	readonly buttons: readonly string[];
}

interface CloseFixture {
	readonly prompts: CapturedClosePrompt[];
	answer?: () => void;
}

async function installClosePrompt(app: ElectronApplication, response: 0 | 1 | 2): Promise<void> {
	await app.evaluate(({ dialog }, response) => {
		const fixture: CloseFixture = { prompts: [] };
		Object.assign(globalThis, { tracktionCloseFixture: fixture });
		dialog.showMessageBox = (windowOrOptions: Electron.BaseWindow | Electron.MessageBoxOptions, options?: Electron.MessageBoxOptions) => {
			const prompt = options ?? ('message' in windowOrOptions ? windowOrOptions : undefined);
			fixture.prompts.push({ message: prompt?.message ?? '', buttons: prompt?.buttons ?? [] });
			return new Promise(resolve => { fixture.answer = () => resolve({ response, checkboxChecked: false }); });
		};
		dialog.showMessageBoxSync = () => 0;
	}, response);
}

async function expectClosePrompt(app: ElectronApplication, title: string): Promise<void> {
	const readPrompts = () => app.evaluate(() => (globalThis as typeof globalThis & { tracktionCloseFixture: CloseFixture }).tracktionCloseFixture.prompts);
	await poll(async () => (await readPrompts()).length > 0, 'Closing did not open the native Save, Discard and Cancel prompt.');
	const prompts = await readPrompts();
	assert.equal(prompts.length, 1, 'Repeated close attempts shared one prompt.');
	assert.ok(prompts[0]?.message.includes(title));
	assert.deepEqual(prompts[0].buttons, ['Save', 'Discard', 'Cancel']);
}

async function answerClosePrompt(app: ElectronApplication): Promise<void> {
	await app.evaluate(() => {
		const { answer } = (globalThis as typeof globalThis & { tracktionCloseFixture: CloseFixture }).tracktionCloseFixture;
		setImmediate(() => answer?.());
	});
}

async function requestApplicationClose(app: ElectronApplication, reason: 'quit' | 'window-close'): Promise<void> {
	await app.evaluate(({ app, BrowserWindow }, reason) => {
		setImmediate(() => {
			if (reason === 'quit') app.quit();
			else BrowserWindow.getAllWindows()[0]?.close();
		});
	}, reason);
}

async function closeApplication(app: ElectronApplication, reason: 'quit' | 'window-close', title: string): Promise<void> {
	const electronProcess = app.process();
	const closed = app.waitForEvent('close', { timeout: 15_000 });
	void closed.catch(() => undefined);
	await requestApplicationClose(app, reason);
	await expectClosePrompt(app, title);
	await answerClosePrompt(app);
	await closed;
	assert.equal(electronProcess.exitCode, 0);
}

async function openFileMenu(page: Page) {
	await page.mouse.move(1, 1);
	await page.getByRole('menubar', { name: 'Application menu', exact: true }).getByRole('menuitem', { name: 'File', exact: true }).press('Enter');
	const menu = page.getByRole('menu', { name: 'File', exact: true });
	await waitForMenuFocus(menu);
	return menu;
}

async function waitForMenuFocus(menu: Locator): Promise<void> {
	const firstEnabledItem = menu.locator(':scope > :is([role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]):not([aria-disabled="true"]):not([disabled])').first();
	await firstEnabledItem.and(menu.page().locator(':focus')).waitFor();
}

async function fileCommand(page: Page, id: string): Promise<void> {
	const menu = await openFileMenu(page);
	await menu.locator(`[data-menu-tooltip-id="${id}"]`).press('Enter');
	await menu.waitFor({ state: 'hidden' });
}

async function renameProject(page: Page, nextTitle: string): Promise<void> {
	const menu = await openFileMenu(page);
	const management = menu.getByRole('menuitem', { name: /^Project management(?:\s|$)/u });
	await management.press('ArrowRight');
	const submenu = management.getByRole('menu');
	await waitForMenuFocus(submenu);
	await submenu.getByRole('menuitem', { name: 'Rename project', exact: true }).press('Enter');
	await menu.waitFor({ state: 'hidden' });
	const rename = page.getByRole('dialog', { name: 'Rename project', exact: true });
	await rename.getByRole('textbox').fill(nextTitle);
	await rename.getByRole('button', { name: 'Save name', exact: true }).click();
	await activeTitle(page, nextTitle);
	await page.locator('[data-save-state][data-state="saved"]').waitFor();
}

async function archiveTitle(path: string): Promise<string> {
	return await withScapeProjectInput(new Blob([Uint8Array.from(await readFile(path))]), undefined, async (entries) => {
		const entry = entries.find(({ filename }) => filename === 'project.json');
		assert.ok(entry?.getData);
		const chunks: Uint8Array[] = [];
		await entry.getData(new WritableStream<Uint8Array>({ write: (chunk) => { chunks.push(chunk); } }));
		return (JSON.parse(Buffer.concat(chunks).toString('utf8')) as { title: string }).title;
	});
}

async function waitForArchiveTitle(path: string, title: string): Promise<void> {
	await poll(async () => (await archiveTitle(path).catch(() => null)) === title, `The archive did not publish “${title}” at ${path}.`);
}

async function waitForAssociation(path: string): Promise<void> {
	const details = await stat(path, { bigint: true });
	await poll(async () => {
		const contents = await readFile(association, 'utf8').catch(() => '{}');
		const records = JSON.parse(contents) as Record<string, { path?: string; identity?: { ino: string; mtimeNs: string } }>;
		return Object.values(records).some(entry => entry.path === path && entry.identity?.ino === String(details.ino)
			&& entry.identity.mtimeNs === String(details.mtimeNs));
	}, 'The project file association was not refreshed after publication.');
}

async function poll(check: () => Promise<boolean>, failure: string): Promise<void> {
	const deadline = Date.now() + 12_000;
	do {
		if (await check()) return;
		await delay(80);
	} while (Date.now() < deadline);
	throw new Error(failure);
}
