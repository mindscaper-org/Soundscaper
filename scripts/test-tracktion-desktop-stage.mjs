/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { watch } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import electron from 'electron';
import { _electron } from 'playwright-core';

import { verifyTracktionExistingUi } from './lib/tracktion-existing-ui-check.ts';
import { verifyTracktionExportAudio } from './lib/tracktion-export-audio-check.ts';
import { verifyTracktionPlaySelection } from './lib/tracktion-play-selection-check.ts';
import { verifyTracktionProjectLibrary } from './lib/tracktion-project-library-check.ts';
import { verifyTracktionDesktopOverdub, verifyTracktionDesktopRecording } from './lib/tracktion-recording-check.ts';

const args = process.argv.slice(2);
if (args.some(arg => arg.startsWith('--') && !['--recording', '--overdub', '--library'].includes(arg))) {
	throw new Error('Usage: test-tracktion-desktop-stage.mjs [APPLICATION] [--recording | --overdub | --library]');
}
const recording = args.includes('--recording');
const overdub = args.includes('--overdub');
const projectLibrary = args.includes('--library');
const stagedApplication = resolve(args.find((arg) => !arg.startsWith('--')) ?? '.desktop-build/app');
const scratch = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-stage-'));
const profile = join(scratch, 'Profile');
let application;
try {
	const env = { ...process.env, XDG_CONFIG_HOME: scratch, APPDATA: scratch };
	delete env.ELECTRON_RUN_AS_NODE;
	application = await _electron.launch({
		executablePath: electron,
		args: [stagedApplication, `--user-data-dir=${profile}`],
		env,
	});
	const window = await application.firstWindow();
	await application.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
	assert.equal(new URL(window.url()).protocol, 'soundscaper-tracktion-app:');
	assert.equal(await window.evaluate(() => typeof require), 'undefined');
	if (projectLibrary) {
		const sessionRoot = join(profile, 'Edit Sessions');
		await mkdir(sessionRoot, { recursive: true });
		let nativeEdit = false;
		const sessions = watch(sessionRoot, (_event, path) => { if (path?.startsWith('edit-')) nativeEdit = true; });
		try { await verifyTracktionProjectLibrary(window, join(profile, 'Soundscaper/project-library/v1/library.sqlite3')); }
		finally { sessions.close(); }
		assert.equal(nativeEdit, true, 'Playback opened the recovered project in a native Tracktion Edit.');
		console.log('The existing editor saved, reopened and recovered a desktop library project and played it through Tracktion.');
	}
	else if (recording || overdub) {
		const captureRoot = join(await application.evaluate(({ app }) => app.getPath('userData')), 'Edit Sessions');
		await mkdir(captureRoot, { recursive: true });
		let nativeCapture = false;
		const captures = watch(captureRoot, (_event, path) => { if (path?.startsWith('capture-')) nativeCapture = true; });
		try {
			await (overdub ? verifyTracktionDesktopOverdub(window) : verifyTracktionDesktopRecording(window));
		}
		finally { captures.close(); }
		assert.equal(nativeCapture, true, 'The existing Record command started the native Tracktion capture peer.');
		console.log(overdub ? 'The Soundscaper editor recorded native Tracktion audio and played the backing Edit on the recorder clock.'
			: 'The existing Soundscaper editor recorded native Tracktion audio and supported undo and redo.');
	}
	else {
		const sessionRoot = join(profile, 'Edit Sessions');
		await mkdir(sessionRoot, { recursive: true });
		await verifyTracktionExistingUi(window);
		const files = await readdir(sessionRoot, { recursive: true });
		const nativeEdit = files.find(path => /^edit-[^/\\]+[/\\]project[/\\]project\.tracktionedit$/u.test(path));
		assert.ok(nativeEdit, 'Play in the existing Soundscaper editor must stage a native Tracktion Edit.');
		assert.match(await readFile(join(sessionRoot, nativeEdit), 'utf8'), /<EDIT\b/u);
		await verifyTracktionPlaySelection(window);
		const renderRoot = join(await application.evaluate(({ app }) => app.getPath('userData')), 'Edit Sessions');
		let nativeRender = false;
		const renders = watch(renderRoot, (_event, path) => { if (path?.startsWith('render-')) nativeRender = true; });
		try { await verifyTracktionExportAudio(window, application); }
		finally { renders.close(); }
		assert.equal(nativeRender, true, 'The existing Export Audio dialog started the native Tracktion renderer.');
		console.log('The existing Soundscaper editor played and exported through native Tracktion.');
	}
} finally {
	try {
		if (application) {
			const child = application.process();
			try {
				// The scratch profile is disposable. Destroying its windows lets main drain the native peers.
				await application.evaluate(({ BrowserWindow }) => {
					setImmediate(() => {
						for (const window of BrowserWindow.getAllWindows()) window.destroy();
					});
				}).catch((error) => {
					if (child.exitCode === null && child.signalCode === null) throw error;
				});
			} finally { await application.close(); }
		}
	}
	finally { await rm(scratch, { recursive: true, force: true }); }
}
