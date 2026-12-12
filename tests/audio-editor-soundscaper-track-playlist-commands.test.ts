/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createEffect } from '../src/common/editor/effects.js';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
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

void test('playlist removal omits the inactive arrangement before taking a detached snapshot', context => {
	const source = createAudioSource({ id: 'dialogue', frameCount: 48, channelCount: 1 });
	const clip = createAudioClip({ id: 'voice-line', sourceId: source.id, timelineStartFrame: 12, durationFrames: 48 });
	const base = createSoundscaperProject({ id: 'playlist-snapshots', now: NOW, sources: [source], clips: [clip],
		tracks: [createAudioTrack({ id: 'voice', clipIds: [clip.id] })] });
	const duplicate = { type: 'track/playlist-create', trackId: 'voice', mode: 'duplicate', id: 'alternate',
		name: 'Alternate', originalId: 'original', originalName: 'Original' } as const;
	const remove = { type: 'track/playlist-remove', trackId: 'voice', id: 'original' } as const;
	const opening = applySoundscaperProjectCommand(base, duplicate, { now: NOW });
	const clone = globalThis.structuredClone;
	let uneditedProjectCopies = 0;
	context.mock.method(globalThis, 'structuredClone', (value: unknown) => {
		if (value === opening) uneditedProjectCopies += 1;
		return clone(value);
	});
	const edited = applySoundscaperProjectCommand(opening, remove, { now: NOW });
	const collection = readTrackPlaylists(edited)[0];
	assert.equal(collection?.activeId, 'alternate');
	assert.deepEqual(collection?.playlists.map(playlist => playlist.id), ['alternate']);
	assert.deepEqual(readTrackPlaylists(opening)[0]?.playlists[0]?.state?.clips, opening.clips);
	assert.deepEqual(edited.clips, opening.clips);
	assert.notStrictEqual(edited.clips[0], opening.clips[0]);
	assert.deepEqual(edited.mixer, opening.mixer);
	assert.equal(uneditedProjectCopies, 0);
	assert.throws(() => applySoundscaperProjectCommand(edited, { ...remove, id: 'alternate' }, { now: NOW }), /before deleting/u);
});

void test('playlist metadata edits skip detector topology scans while a real activation still checks', () => {
	const source = createAudioSource({ id: 'dialogue', frameCount: 48, channelCount: 1 });
	const clip = createAudioClip({ id: 'voice-line', sourceId: source.id, durationFrames: 48 });
	const base = createSoundscaperProject({ id: 'playlist-detectors', now: NOW, sources: [source], clips: [clip],
		tracks: [createAudioTrack({ id: 'voice', clipIds: [clip.id] }), createAudioTrack({ id: 'guide' })] });
	const ducked = applySoundscaperProjectCommand(base, {
		type: 'effect/add', scope: 'clip', trackId: clip.id,
		effect: createEffect('audacity-auto-duck', { id: 'dialogue-duck', context: { controlTrackId: 'guide' } }),
	}, { now: NOW });
	const prepared = applySoundscaperProjectCommand(ducked, { type: 'track/playlist-create', trackId: 'voice', mode: 'duplicate',
		id: 'alternate', name: 'Alternate', originalId: 'original', originalName: 'Original' }, { now: NOW });
	let scans = 0;
	const map = Array.prototype.map;
	Array.prototype.map = new Proxy(map, { apply(target, receiver: unknown, args) {
		if (Array.isArray(receiver) && receiver.length === 1 && (receiver[0] as { id?: string } | undefined)?.id === clip.id
			&& new Error().stack?.includes('at controlGraph')) scans += 1;
		return Reflect.apply(target, receiver, args) as unknown;
	},
	});
	try {
		const renamed = applySoundscaperProjectCommand(prepared, { ...rename, name: 'Reviewed' }, { now: NOW });
		const retired = applySoundscaperProjectCommand(renamed, { type: 'track/playlist-remove', trackId: 'voice', id: 'original' }, { now: NOW });
		assert.strictEqual(applySoundscaperProjectCommand(prepared, { type: 'track/playlist-activate', trackId: 'voice', id: 'alternate' }), prepared);
		assert.deepEqual(retired.clips, prepared.clips);
		assert.deepEqual(readTrackPlaylists(retired)[0]?.playlists.map(playlist => playlist.name), ['Reviewed']);
		assert.equal(scans, 0);
		const activated = applySoundscaperProjectCommand(prepared, { type: 'track/playlist-activate', trackId: 'voice', id: 'original' }, { now: NOW });
		assert.equal(readTrackPlaylists(activated)[0]?.activeId, 'original');
		assert.deepEqual(activated.clips, prepared.clips);
		assert.equal(scans, 2);
	} finally { Array.prototype.map = map; }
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
