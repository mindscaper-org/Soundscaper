/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { watch } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import electron from 'electron';
import { _electron } from 'playwright-core';

import { legacySoundscaperArchive } from '../native/soundscaper-tracktion/tests/legacy_project_fixture.ts';
import { tracktionExportSelection, verifyReopenedTracktionExport } from './lib/tracktion-export-audio-check.ts';

const [originalRoot, upgrade = '.desktop-build/app'] = process.argv.slice(2);
if (process.platform !== 'linux' || !originalRoot) {
	throw new Error('Pass the original Soundscaper checkout and the Tracktion app directory to the isolated Linux profile upgrade check.');
}
const sandbox = await mkdtemp(join(tmpdir(), 'soundscaper-profile-upgrade-'));
const env = { ...process.env, XDG_CONFIG_HOME: join(sandbox, 'config'), XDG_DATA_HOME: join(sandbox, 'data'),
	XDG_CACHE_HOME: join(sandbox, 'cache'), XDG_STATE_HOME: join(sandbox, 'state') };
delete env.ELECTRON_RUN_AS_NODE;
const profilePath = join(env.XDG_CONFIG_HOME, 'Soundscaper');
const browserDataPath = join(env.XDG_DATA_HOME, 'Soundscaper', 'browser');
let application;
try {
	await mkdir(profilePath, { recursive: true });
	const cwd = resolve(originalRoot);
	application = await _electron.launch({ executablePath: electron, args: [join(cwd, '.desktop-build/app')], cwd, env });
	const baseline = await application.firstWindow();
	assert.equal(new URL(baseline.url()).protocol, 'soundscaper-app:');
	await assertProfilePaths(application);
	const editor = soundscaperEditor(baseline);
	await editor.waitFor();
	const priorId = await editor.getAttribute('data-project-id');
	const archive = await legacySoundscaperArchive({ automation: 'hold', selection: tracktionExportSelection });
	await editor.locator('[data-aup4-input]').setInputFiles({ name: 'Profile upgrade.sscape', mimeType: 'application/zip',
		buffer: Buffer.from(await archive.arrayBuffer()) });
	await editor.getByText('<Lead>', { exact: true }).first().waitFor();
	await editor.locator('[data-save-state][data-state="saved"]').waitFor();
	const savedId = await editor.getAttribute('data-project-id');
	assert.ok(savedId && savedId !== priorId);
	await application.close();
	application = undefined;

	application = await _electron.launch({ executablePath: electron, args: [resolve(upgrade)], env });
	const upgraded = await application.firstWindow();
	assert.equal(new URL(upgraded.url()).protocol, 'soundscaper-app:', 'The upgrade uses the existing Chromium media origin.');
	await assertProfilePaths(application);
	await upgraded.waitForFunction((projectId) => document.querySelector('#kw-audio-editor-design-system')?.getAttribute('data-project-id') === projectId, savedId);
	const sessionRoot = join(profilePath, 'Edit Sessions');
	await mkdir(sessionRoot, { recursive: true });
	let openedNativePlayback = false;
	let openedNativeRender = false;
	const sessions = watch(sessionRoot, (_event, file) => {
		if (file?.startsWith('edit-')) openedNativePlayback = true;
		if (file?.startsWith('render-')) openedNativeRender = true;
	});
	try {
		const reopened = soundscaperEditor(upgraded);
		const playhead = reopened.locator('[data-playhead]');
		const start = Number(await playhead.getAttribute('aria-valuenow'));
		await reopened.getByRole('button', { name: 'Play', exact: true }).click();
		await reopened.getByRole('button', { name: 'Pause', exact: true }).waitFor();
		await upgraded.waitForFunction((frame) => Number(document.querySelector('[data-playhead]')?.getAttribute('aria-valuenow')) > frame, start);
		await reopened.getByRole('button', { name: 'Stop', exact: true }).click();
		await verifyReopenedTracktionExport(upgraded, application);
	}
	finally { sessions.close(); }
	assert.ok(openedNativePlayback, 'Playback opened a native Tracktion Edit with the previously stored audio.');
	assert.ok(openedNativeRender, 'Export used a native Tracktion Edit with the previously stored audio.');
	console.log('Tracktion reopened the original Soundscaper profile, played the saved project, and exported the expected stereo PCM.');
} finally {
	try { await application?.close(); }
	finally { await rm(sandbox, { recursive: true, force: true }); }
}

function soundscaperEditor(page) {
	return page.locator('#kw-audio-editor-design-system[data-audio-editor-bound="true"]:not([data-project-activation-pending])');
}

async function assertProfilePaths(app) {
	const paths = await app.evaluate(({ app }) => ({ profile: app.getPath('userData'), browser: app.getPath('sessionData') }));
	assert.deepEqual(paths, { profile: profilePath, browser: browserDataPath });
}
