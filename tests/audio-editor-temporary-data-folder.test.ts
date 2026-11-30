/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { createAudioEditorFileService } from '../src/common/editor/file-service.js';

test('the desktop editor reads and chooses temporary data folders through its scoped file port', async () => {
	const folder = '/local/project-library';
	const initial = Object.freeze({ folder, selectedFolder: folder, restartRequired: false });
	const pending = Object.freeze({ folder, selectedFolder: '/local/new-library', restartRequired: true });
	const operations: string[] = [];
	const service = createAudioEditorFileService({ bridge: null, linkedMediaBridge: {
		async temporaryDataStatus() { operations.push('status'); return initial; },
		async chooseTemporaryDataFolder() { operations.push('choose'); return pending; },
	} });
	assert.equal(service.desktopTemporaryDataAvailable, true);
	assert.deepEqual(await service.temporaryDataStatus(), initial);
	assert.deepEqual(await service.chooseTemporaryDataFolder(), pending);
	assert.deepEqual(operations, ['status', 'choose']);
	const browser = createAudioEditorFileService({ bridge: null });
	assert.equal(browser.desktopTemporaryDataAvailable, false);
	assert.equal(browser.temporaryDataStatus(), null);
	assert.equal(browser.chooseTemporaryDataFolder(), null);
});
