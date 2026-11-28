/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { watch } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import electron from 'electron';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';

import { legacySoundscaperArchive } from '../native/soundscaper-tracktion/tests/legacy_project_fixture.ts';
import { createAup3Fixture } from '../tests/aup3-fixture.js';
import { getMenuItem } from '../tests/browser/audio-editor-test-helpers.js';
import { aup4NativeRichFixture } from '../tests/fixtures/aup4-native-rich.js';

const target = resolve(process.argv[2] ?? '.desktop-build/app');
const productionProfile = process.argv[3] === '--production-profile';
if (productionProfile && process.platform !== 'linux') throw new Error('The production-profile fixture requires Linux XDG isolation.');
const scratch = await mkdtemp(join(tmpdir(), 'scape-association-'));
const configRoot = join(scratch, 'config');
const inheritedEnv = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
const env: Record<string, string> = { ...inheritedEnv, XDG_CONFIG_HOME: configRoot, XDG_DATA_HOME: join(scratch, 'data'),
	XDG_CACHE_HOME: join(scratch, 'cache'), XDG_STATE_HOME: join(scratch, 'state') };
delete env.ELECTRON_RUN_AS_NODE;
const profile = productionProfile ? join(configRoot, 'Soundscaper') : join(scratch, 'profile');
const args = [target, ...(productionProfile ? [] : [`--user-data-dir=${profile}`])];
const executable = String(electron);
const requestOpen = promisify(execFile);
let app: ElectronApplication | undefined;
try {
	const coldProjects = await Promise.all(Array.from({ length: 5 }, (_, index) => makeProject(`Cold Mix ${index + 1}`)));
	const warmProject = await makeProject('Warm Mix');
	const eventProject = await makeProject('Open Event Mix', 'scape');
	const pickedProject = await makeProject('Picked Mix');
	const aup3 = 'Legacy Audacity.aup3';
	const aup4 = 'Audacity Mix.aup4';
	await writeFile(join(scratch, aup3), await createAup3Fixture());
	await writeFile(join(scratch, aup4), aup4NativeRichFixture());
	app = await _electron.launch({ executablePath: executable, args: [...args, ...coldProjects], env });
	const page = await app.firstWindow();
	const errors: string[] = [];
	page.on('pageerror', (error) => errors.push(error.message));
	page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
	try {
		for (let index = 1; index <= coldProjects.length; index += 1) await projectTab(page, `Cold Mix ${index}`).waitFor({ timeout: 20_000 });
	} catch (cause) {
		const tabs = await page.getByRole('navigation', { name: 'Project tabs' }).getByRole('tab').allTextContents();
		const status = await page.locator('[data-editor-status]').allTextContents();
		throw new Error(`Shell project opens are missing. Tabs: ${tabs.join(', ')}. ${status.join(' ')}\n${errors.join('\n')}`, { cause });
	}
	await requestOpen(executable, [...args, pathToFileURL(warmProject).href], { cwd: scratch, env, timeout: 12_000 });
	await projectTab(page, 'Warm Mix').waitFor();
	await app.evaluate(({ app: application }, path) => {
		application.emit('open-file', { preventDefault() {} }, path);
	}, eventProject);
	await projectTab(page, 'Open Event Mix').waitFor();
	const audacityRequests: string[] = [];
	page.context().on('response', (response) => {
		const url = new URL(response.url());
		if (/aup[34]|sqlite/u.test(url.pathname)) audacityRequests.push(`${response.status()} ${url.pathname.split('/').at(-1)}`);
	});
	const editor = page.locator('#kw-audio-editor-design-system[data-audio-editor-bound="true"]:not([data-project-activation-pending])');
	try {
		await requestOpen(executable, [...args, aup3], { cwd: scratch, env, timeout: 12_000 });
		await editor.getByText('Fixture track', { exact: true }).first().waitFor({ timeout: 15_000 });
		await requestOpen(executable, [...args, aup4], { cwd: scratch, env, timeout: 12_000 });
		await editor.and(page.locator('[data-track-count="2"][data-clip-count="5"]')).waitFor({ timeout: 15_000 });
	}
	catch (cause) {
		const status = await page.locator('[data-editor-status]').allTextContents();
		const tabs = await page.getByRole('navigation', { name: 'Project tabs' }).getByRole('tab').allTextContents();
		const text = await page.locator('body').innerText();
		throw new Error(`The Audacity project did not open. Tabs: ${tabs.join(', ')}. ${status.join(' ')}\n${errors.join('\n')}\n${audacityRequests.join('\n')}\n${text.slice(-3500)}`, { cause });
	}
	await app.evaluate(({ dialog }, path) => {
		dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
	}, pickedProject);
	await page.getByRole('menubar', { name: 'Application menu' }).getByRole('menuitem', { name: 'File', exact: true }).click();
	await getMenuItem(page.getByRole('menu', { name: 'File', exact: true }), 'Open').click();
	await projectTab(page, 'Picked Mix').waitFor();
	await editor.getByText('<Lead>', { exact: true }).first().waitFor();
	const sessionRoot = join(profile, 'Edit Sessions');
	await mkdir(sessionRoot, { recursive: true });
	const nativeSessions = new Set<string>();
	const watcher = watch(sessionRoot, (_event, name) => { if (name) nativeSessions.add(name); });
	try {
		await editor.getByRole('button', { name: 'Play', exact: true }).click();
		await editor.getByRole('button', { name: 'Pause', exact: true }).waitFor();
		await page.waitForFunction(() => Number(document.querySelector('[data-playhead]')?.getAttribute('aria-valuenow')) > 480);
	} finally { watcher.close(); }
	assert.ok([...nativeSessions].some((name) => name.startsWith('edit-')), 'The file opened by the existing File menu played in a native Tracktion Edit.');
	console.log('Cold and running-instance project opens and the File menu opened projects in the regular editor. The native Tracktion session played the project.');
} finally {
	try { await app?.close(); }
	finally { await rm(scratch, { recursive: true, force: true }); }
}

async function makeProject(title: string, extension = 'sscape'): Promise<string> {
	const path = join(scratch, `${title}.${extension}`);
	const archive = await legacySoundscaperArchive({ automation: 'hold', durationFrames: 96_000, title });
	await writeFile(path, new Uint8Array(await archive.arrayBuffer()));
	return path;
}

function projectTab(page: Page, title: string) {
	return page.getByRole('navigation', { name: 'Project tabs' }).getByRole('tab', { name: title, exact: true });
}
