/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createExportRenderProject } from '../src/common/editor/controller/export/export-render-project.ts';
import { readSessionSnapshots } from '../src/common/editor/session-snapshots.ts';
import { readTrackPlaylists } from '../src/common/editor/track-playlists.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { projectForTracktionEdit } from '../src/soundscaper/tracktion-editor-render.ts';
import { buildLegacyTracktionEdit } from '../src/soundscaper/tracktion-legacy-edit.ts';
import { tracktionSequenceProject } from './helpers/tracktion-sequence-project.ts';

const save = { type: 'project/snapshot-create', id: 'saved', name: 'Before editing', createdAt: '2026-11-28T12:00:00.000Z' } as const;
const playlist = { type: 'track/playlist-create', trackId: 'track', id: 'edit', name: 'New edit',
	originalId: 'original', originalName: 'Original', mode: 'empty' } as const;

test('Tracktion stages the active arrangement and leaves alternative recordings available for recall', () => {
	const original = createSoundscaperProject({ sampleRate: 48_000,
		sources: [{ id: 'voice', frameCount: 48_000, channelCount: 2 }, { id: 'music', frameCount: 48_000, channelCount: 2 }],
		tracks: [{ id: 'track', type: 'audio', clipIds: ['voice-clip'] }],
		clips: [{ id: 'voice-clip', title: 'Original voice', sourceId: 'voice', durationFrames: 48_000 }],
	});
	for (const choice of [save, playlist]) {
		const stored = applySoundscaperProjectCommand(original, choice);
		const empty = choice === save ? applySoundscaperProjectCommand(stored, { type: 'clip/remove', clipId: 'voice-clip' }) : stored;
		const active = applySoundscaperProjectCommand(empty, { type: 'clip/add', trackId: 'track',
			clip: { id: 'music-clip', title: 'Current music', kind: 'audio', sourceId: 'music', durationFrames: 36_000 } });
		const staged = projectForTracktionEdit(active);
		assert.ok(staged);
		assert.ok(validateSoundscaperProject(staged));
		assert.deepEqual(staged.sources.map(({ id }) => id), ['music']);
		assert.deepEqual(staged.clips.map(({ id }) => id), ['music-clip']);
		assert.deepEqual(readSessionSnapshots(staged), []);
		assert.deepEqual(readTrackPlaylists(staged), []);
		assert.equal(readSessionSnapshots(active).length + readTrackPlaylists(active).length, 1);
		assert.deepEqual(active.sources.map(({ id }) => id), ['voice', 'music']);
		assert.throws(() => buildLegacyTracktionEdit(active), /playlists, snapshots/u);

		const recalled = applySoundscaperProjectCommand(active, choice === save
			? { type: 'project/snapshot-restore', id: save.id }
			: { type: 'track/playlist-activate', trackId: 'track', id: playlist.originalId });
		const recall = projectForTracktionEdit(recalled);
		assert.ok(recall);
		assert.deepEqual(recall.sources.map(({ id }) => id), ['voice']);
		assert.deepEqual(recall.clips.map(({ id }) => id), ['voice-clip']);
		assert.match(buildLegacyTracktionEdit(recall, { timelineOnly: true }).edit, /name="Original voice"/u);
	}
});

test('a playlist on another sequence does not interrupt the active Tracktion delivery', () => {
	const document = applySoundscaperProjectCommand(tracktionSequenceProject(), { ...playlist, trackId: 'alternate-track', mode: 'duplicate' });
	const scope = createExportRenderProject(document);
	const staged = projectForTracktionEdit(scope);
	assert.ok(staged);
	assert.ok(validateSoundscaperProject(staged));
	assert.deepEqual(staged.tracks.map(({ id }) => id), ['primary-track']);
	assert.deepEqual(staged.sources.map(({ id }) => id), ['primary-source']);
	assert.equal(readTrackPlaylists(document).length, 1);
});
