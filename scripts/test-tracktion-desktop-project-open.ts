/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { watch } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import electron from 'electron';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';

import { legacySoundscaperArchive } from '../native/soundscaper-tracktion/tests/legacy_project_fixture.ts';
import { inspectWavLayout } from '../src/common/editor/wav.js';
import { createAup3Fixture } from '../tests/aup3-fixture.js';
import { closeDialog, getMenuItem } from '../tests/browser/audio-editor-test-helpers.js';
import { aup4NativeRichFixture } from '../tests/fixtures/aup4-native-rich.js';
import { verifyTracktionDesktopChapters, verifyTracktionDesktopMastering } from './lib/tracktion-chapter-export-check.ts';
import { tracktionExportSelection, verifyEntireDesktopTracktionWav, verifyReopenedTracktionExport } from './lib/tracktion-export-audio-check.ts';
import { verifyTracktionTailExports } from './lib/tracktion-export-tail-check.ts';
import {
	exportDesktopArchive, openTracktionMusicalClipExport, verifyTracktionMusicalClipArchive,
	verifyDirectDesktopTracktionGateClips, verifyDirectDesktopTracktionGateStems, verifyDirectDesktopTracktionStems,
} from './lib/tracktion-stem-export-check.ts';

const target = resolve(process.argv[2] ?? '.desktop-build/app');
const productionProfile = process.argv[3] === '--production-profile';
if (productionProfile && process.platform !== 'linux') throw new Error('The production-profile fixture requires Linux XDG isolation.');
const scratch = await mkdtemp(join(tmpdir(), 'scape-association-'));
const configRoot = join(scratch, 'config');
const inheritedEnv = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
const env: Record<string, string> = { ...inheritedEnv, XDG_CONFIG_HOME: configRoot, XDG_DATA_HOME: join(scratch, 'data'),
	XDG_CACHE_HOME: join(scratch, 'cache'), XDG_STATE_HOME: join(scratch, 'state'), XDG_PROJECTS_DIR: join(scratch, 'projects') };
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
	const pickedFrames = 9_000_000;
	const pickedProject = await makeProject('Picked Mix', 'sscape', pickedFrames, tracktionExportSelection);
	const previousStagingLimit = 65 * 1024 * 1024;
	assert.ok((await stat(pickedProject)).size > previousStagingLimit);
	const aup3 = 'Legacy Audacity.aup3';
	const aup4 = 'Audacity Mix.aup4';
	await writeFile(join(scratch, aup3), await createAup3Fixture());
	await writeFile(join(scratch, aup4), aup4NativeRichFixture());
	app = await _electron.launch({ executablePath: executable, args: [...args, ...coldProjects], env });
	const application = app;
	const page = await application.firstWindow();
	page.setDefaultTimeout(20_000);
	const errors: string[] = [];
	page.on('pageerror', (error) => errors.push(error.message));
	page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
	try {
		await page.waitForFunction((count) => {
			const titles = new Set([...document.querySelectorAll('[aria-label="Project tabs"] [role="tab"]')].map(tab => tab.textContent));
			return Array.from({ length: count }, (_, index) => `Cold Mix ${index + 1}`).every(title => titles.has(title));
		}, coldProjects.length);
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
	const started = performance.now();
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await editor.getByRole('button', { name: 'Pause', exact: true }).waitFor();
	await page.waitForFunction(() => Number(document.querySelector('[data-playhead]')?.getAttribute('aria-valuenow')) > 480);
	const playbackMilliseconds = performance.now() - started;
	const entries = await readdir(sessionRoot);
	const nativeEdit = entries.find(name => name.startsWith('edit-'));
	assert.ok(nativeEdit, 'The file above the former staging limit played in a native Tracktion Edit.');
	const media = join(sessionRoot, nativeEdit, 'project', 'media');
	const waves = await readdir(media);
	assert.equal(waves.length, 1);
	const expectedWave = inspectWavLayout({ float: true, totalFrames: pickedFrames, sampleRate: 48_000, channelCount: 2 });
	assert.equal((await stat(join(media, waves[0]!))).size, expectedWave.byteLength, 'The native Edit received the full audio source.');
	assert.equal(entries.filter(name => name.startsWith('playback-archive-')).length, 0, 'The temporary archive was released before playback.');
	await editor.getByRole('button', { name: 'Pause', exact: true }).click();
	const play = editor.getByRole('button', { name: 'Play', exact: true });
	await play.waitFor();
	const pausedFrame = Number(await editor.locator('[data-playhead]').getAttribute('aria-valuenow'));
	const resumed = performance.now();
	await play.click();
	await page.waitForFunction(frame => Number(document.querySelector('[data-playhead]')?.getAttribute('aria-valuenow')) > frame + 480, pausedFrame);
	assert.deepEqual((await readdir(sessionRoot)).filter(name => name.startsWith('edit-')), [nativeEdit]);
	console.log(`The regular editor played its 72 MB stereo source in native Tracktion after ${Math.round(playbackMilliseconds)} ms and resumed in ${Math.round(performance.now() - resumed)} ms.`);
	await editor.getByRole('button', { name: 'Stop', exact: true }).click();
	let renderedByTracktion = false;
	const sessions = watch(sessionRoot, (_event, name) => { if (name?.startsWith('render-') && !name.startsWith('render-archive-')) renderedByTracktion = true; });
	try { await verifyReopenedTracktionExport(page, app); }
	finally { sessions.close(); }
	assert.ok(renderedByTracktion, 'Tracktion rendered the selection from the large project.');
	assert.deepEqual((await readdir(sessionRoot)).filter(name => name.startsWith('render-')), []);
	console.log('Export Audio rendered the exact selected samples from the 72 MB source and released the temporary render.');
	renderedByTracktion = false;
	const longSessions = watch(sessionRoot, (_event, name) => { if (name?.startsWith('render-') && !name.startsWith('render-archive-')) renderedByTracktion = true; });
	try { await verifyEntireDesktopTracktionWav(page, app, pickedFrames); }
	finally { longSessions.close(); }
	assert.ok(renderedByTracktion, 'Tracktion rendered a mix above the buffered PCM limit.');
	assert.deepEqual((await readdir(sessionRoot)).filter(name => name.startsWith('render-')), []);
	console.log('Entire project exported all 9,000,000 frames through Tracktion and released the WAV scratch file.');
	await closeDialog(page.getByRole('dialog', { name: 'Export audio', exact: true }));
	await verifyNativeRenders(sessionRoot, () => verifyTracktionTailExports(page, application));
	console.log('Export Audio used native Tracktion for selected tails and a wrapped loop with exact PCM boundaries.');
	await closeDialog(page.getByRole('dialog', { name: 'Export audio', exact: true }));
	await verifyNativeRenders(sessionRoot, () => verifyDirectDesktopTracktionStems(page, application));
	console.log('The regular export dialog wrote routed Tracktion stems directly to its prepared ZIP destination.');
	await closeDialog(page.getByRole('dialog', { name: 'Export audio', exact: true }));
	await verifyNativeRenders(sessionRoot, () => verifyDirectDesktopTracktionGateStems(page, application), 3);
	console.log('The regular export dialog used Tracktion to sum muted pre-fader and panned post-fader Gate inputs.');
	await closeDialog(page.getByRole('dialog', { name: 'Export audio', exact: true }));
	await verifyNativeRenders(sessionRoot, () => verifyDirectDesktopTracktionGateClips(page, application), 3);
	console.log('Individual clip export used Tracktion and retained muted key signals and the neutral delivery master.');
	await closeDialog(page.getByRole('dialog', { name: 'Export audio', exact: true }));
	await verifyNativeRenders(sessionRoot, async () => {
		await verifyTracktionMusicalClipArchive(await exportDesktopArchive(application, () => openTracktionMusicalClipExport(page)));
	}, 1);
	console.log('Individual clip export used Tracktion for a beat-anchored clip with pan automation through a tempo change.');
	for (const split of ['markers', 'labels'] as const) {
		await closeDialog(page.getByRole('dialog', { name: 'Export audio', exact: true }));
		await verifyNativeRenders(sessionRoot, () => verifyTracktionDesktopChapters(page, application, split));
		console.log(`Tracktion rendered both chapters from the authored ${split}.`);
	}
	await closeDialog(page.getByRole('dialog', { name: 'Export audio', exact: true }));
	await verifyNativeRenders(sessionRoot, () => verifyTracktionDesktopMastering(page, application));
	console.log('Tracktion rendered each distinct mastering region and the delivered WAV kept the authored order and silence.');
} finally {
	try {
		if (app) {
			await app.evaluate(({ app }) => { setImmediate(() => app.exit()); }).catch(() => undefined);
			await app.close();
		}
	}
	finally { await rm(scratch, { recursive: true, force: true }); }
}

async function verifyNativeRenders(sessionRoot: string, exportAudio: () => Promise<unknown>, expectedRenders = 2) {
	const nativeWavs = new Set<string>();
	const watcher = watch(sessionRoot, { recursive: true }, (_event, name) => {
		if (name && /^render-[^/]+\/exchange\/output\/[a-f0-9]{32}\.wav$/u.test(name.replaceAll('\\', '/'))) nativeWavs.add(name);
	});
	try { await exportAudio(); }
	finally { watcher.close(); }
	assert.equal(nativeWavs.size, expectedRenders, 'Tracktion completed every render.');
	assert.deepEqual((await readdir(sessionRoot)).filter(name => name.startsWith('render-')), []);
}

async function makeProject(title: string, extension = 'sscape', durationFrames = 96_000, selection?: typeof tracktionExportSelection): Promise<string> {
	const path = join(scratch, `${title}.${extension}`);
	const archive = await legacySoundscaperArchive({ automation: 'hold', durationFrames, title, selection });
	await writeFile(path, new Uint8Array(await archive.arrayBuffer()));
	return path;
}

function projectTab(page: Page, title: string) {
	return page.getByRole('navigation', { name: 'Project tabs' }).getByRole('tab', { name: title, exact: true });
}
