/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { watch } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import electron from 'electron';
import { _electron } from 'playwright-core';

import { wavFixture } from '../native/soundscaper-tracktion/tests/wave_fixture.ts';
import { inspectWavBlobPcm } from '../src/common/editor/wav-import.js';
import { createWavBlobPcmChunkReader } from '../src/common/editor/wav-pcm-chunk-reader.ts';
import { getMenuItem } from '../tests/browser/audio-editor-test-helpers.js';
import { captureDesktopWav, readDesktopOutput } from './lib/tracktion-export-audio-check.ts';

const target = resolve(process.argv[2] ?? '.desktop-build/app');
const productionProfile = process.argv[3] === '--production-profile';
if (productionProfile && process.platform !== 'linux') throw new Error('The production-profile fixture requires Linux XDG isolation.');
const scratch = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-linked-'));
const env = { ...process.env, XDG_CONFIG_HOME: join(scratch, 'config'), XDG_DATA_HOME: join(scratch, 'data'),
	XDG_CACHE_HOME: join(scratch, 'cache'), XDG_STATE_HOME: join(scratch, 'state') };
delete env.ELECTRON_RUN_AS_NODE;
const profile = productionProfile ? join(env.XDG_CONFIG_HOME, 'Soundscaper') : join(scratch, 'profile');
const input = join(scratch, 'external-original.wav');
const launch = () => _electron.launch({ executablePath: electron, env,
	args: [target, ...(productionProfile ? [] : [`--user-data-dir=${profile}`])] });
let app;
try {
	await writeFile(input, wavFixture(96_000));
	app = await launch();
	const first = await app.firstWindow();
	await first.bringToFront();
	await app.evaluate(({ dialog }, path) => {
		dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
	}, input);
	const editor = workspace(first);
	await editor.waitFor();
	await editor.locator('[data-save-state][data-state="saved"]').waitFor();
	const bin = editor.getByRole('button', { name: 'Link WAV', exact: true });
	if (!await editor.locator('[data-workspace-panel="project-bin"]').isVisible()) {
		await chooseCommandAction(first, editor, 'Window', 'Project bin');
	}
	try { await bin.click({ timeout: 8000 }); }
	catch (cause) {
		const controls = await editor.locator('[data-project-bin-import] button').allTextContents();
		throw new Error(`Link WAV is unavailable in the editor. Project Bin buttons are ${controls.join(', ')}.`, { cause });
	}
	await editor.getByRole('button', { name: /Add to timeline:.*external-original/u }).click();
	await editor.and(first.locator('[data-clip-count="1"]')).waitFor();
	await editor.locator('[data-save-state][data-state="saved"]').waitFor();
	const id = await editor.getAttribute('data-project-id');
	assert.ok(id);
	await app.close();
	app = undefined;

	app = await launch();
	const restored = await app.firstWindow();
	await restored.bringToFront();
	const errors = [];
	restored.on('pageerror', (error) => errors.push(error.message));
	restored.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
	await restored.waitForFunction((projectId) => document.querySelector('#kw-audio-editor-design-system')?.getAttribute('data-project-id') === projectId, id);
	const reopened = workspace(restored);
	await reopened.and(restored.locator('[data-clip-count="1"]')).waitFor();
	const sessionRoot = join(profile, 'Edit Sessions');
	await mkdir(sessionRoot, { recursive: true });
	const nativeSessions = new Set();
	const watcher = watch(sessionRoot, (_event, name) => { if (name) nativeSessions.add(name); });
	try {
		await reopened.getByRole('button', { name: 'Play', exact: true }).click();
		await reopened.getByRole('button', { name: 'Pause', exact: true }).waitFor();
		await restored.waitForFunction(() => Number(document.querySelector('[data-playhead]')?.getAttribute('aria-valuenow')) > 480);
		await reopened.getByRole('button', { name: 'Stop', exact: true }).click();
		await captureDesktopWav(restored);
		await chooseCommandAction(restored, reopened, 'File', 'Export audio');
		const exportDialog = restored.getByRole('dialog', { name: 'Export audio', exact: true });
		await exportDialog.getByRole('button', { name: 'Export', exact: true }).click();
		try { await exportDialog.locator('[data-export-download]').waitFor({ timeout: 15_000 }); }
		catch (cause) {
			const status = await restored.locator('[data-editor-status]').allTextContents();
			throw new Error(`Linked audio export failed. ${status.join(' ')}\n${await exportDialog.innerText()}\n${errors.join('\n')}\n${[...nativeSessions].join(', ')}`, { cause });
		}
		const blob = new Blob([await readDesktopOutput(restored)]);
		const descriptor = await inspectWavBlobPcm(blob);
		assert.equal(descriptor.sampleRate, 48_000);
		assert.equal(descriptor.channelCount, 2);
		assert.equal(descriptor.frameCount, 96_000);
		const { channels: [left, right] } = await createWavBlobPcmChunkReader(blob, { descriptor }).readChunk(0);
		assert.ok(Math.abs(left[2048] - 0.125) < 1e-6 && Math.abs(right[2048] + 0.0625) < 1e-6);
	} finally { watcher.close(); }
	assert.ok([...nativeSessions].some((name) => name.startsWith('edit-')), 'Linked audio played through a native Tracktion Edit.');
	assert.ok([...nativeSessions].some((name) => name.startsWith('render-')), 'Linked audio exported through a native Tracktion Edit.');
	console.log('The linked WAV survived restart and played and exported with the expected stereo PCM through native Tracktion.');
} finally {
	try { await app?.close(); }
	finally { await rm(scratch, { recursive: true, force: true }); }
}

function workspace(page) {
	return page.locator('#kw-audio-editor-design-system[data-audio-editor-bound="true"]:not([data-project-activation-pending])');
}

async function chooseCommandAction(page, editor, menu, action) {
	await editor.getByRole('menubar', { name: 'Application menu', exact: true })
		.getByRole('menuitem', { name: menu, exact: true }).click();
	await getMenuItem(page.getByRole('menu', { name: menu, exact: true }), action).click();
}
