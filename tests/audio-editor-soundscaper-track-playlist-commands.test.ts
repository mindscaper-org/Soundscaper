/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { readTrackPlaylists } from '../src/common/editor/track-playlist-records.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProjectHistory, executeSoundscaperProjectCommand } from '../src/soundscaper/editor-project-history.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

const NOW = '2026-12-11T12:00:00.000Z';
const rename = { type: 'track/playlist-rename', trackId: 'voice', id: 'alternate', name: ' Alternate ' } as const;

test('renaming a playlist to its current normalized name preserves the history and collection order', () => {
	const project = projectFixture();
	const history = createSoundscaperProjectHistory(project);
	const result = executeSoundscaperProjectCommand(history, rename, { now: NOW });
	assert.equal(result.undoStack.length, 0);
	assert.deepEqual(readTrackPlaylists(result.present).map(collection => collection.trackId), ['voice', 'music']);
	assert.strictEqual(result, history);
	const locked = applySoundscaperProjectCommand(project, { type: 'track/update', trackId: 'voice', changes: { locked: true } });
	assert.throws(() => applySoundscaperProjectCommand(locked, rename), /playlist track is locked/iu);
});

test('an unchanged playlist rename avoids copying the complete project', context => {
	const project = projectFixture();
	const clone = globalThis.structuredClone;
	let projectCopies = 0;
	context.mock.method(globalThis, 'structuredClone', (value: unknown) => {
		if (value === project) projectCopies += 1;
		return clone(value);
	});
	applySoundscaperProjectCommand(project, rename, { now: NOW });
	assert.equal(projectCopies, 0);
});

test('reactivating the current playlist avoids copying and still rejects a locked track', context => {
	const project = projectFixture();
	const locked = applySoundscaperProjectCommand(project, { type: 'track/update', trackId: 'voice', changes: { locked: true } });
	const activate = { type: 'track/playlist-activate', trackId: 'voice', id: 'alternate' } as const;
	const clone = globalThis.structuredClone;
	let projectCopies = 0;
	context.mock.method(globalThis, 'structuredClone', (value: unknown) => {
		if (value === project) projectCopies += 1;
		return clone(value);
	});
	assert.strictEqual(applySoundscaperProjectCommand(project, activate, { now: NOW }), project);
	assert.equal(projectCopies, 0);
	assert.throws(() => applySoundscaperProjectCommand(locked, activate), /playlist track is locked/iu);
});

function projectFixture() {
	const project = createSoundscaperProject({ id: 'playlist-renames', now: NOW, tracks: [
		{ id: 'voice', type: 'audio' }, { id: 'music', type: 'audio' },
	] });
	return ['voice', 'music'].reduce((current, trackId) => applySoundscaperProjectCommand(current, {
		type: 'track/playlist-create', trackId, mode: 'duplicate', id: 'alternate', name: 'Alternate',
		originalId: 'original', originalName: 'Original',
	}, { now: NOW }), project);
}
