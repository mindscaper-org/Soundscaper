/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createExportRenderProject } from '../src/common/editor/controller/export/export-render-project.ts';
import {
	inheritTrackFolderMediaStateProjectionV12, projectTrackFolderMediaStateV12,
} from '../src/common/editor/track-folder-media-runtime.ts';
import { validateSoundscaperProject } from '../src/soundscaper/editor-project-validation.ts';
import { projectForTracktionEdit } from '../src/soundscaper/tracktion-editor-render.ts';
import { buildLegacyTracktionEdit } from '../src/soundscaper/tracktion-legacy-edit.ts';
import { tracktionSequenceProject } from './helpers/tracktion-sequence-project.ts';

test('Tracktion timeline playback retains the canonical union across sequences', () => {
	const project = tracktionSequenceProject();
	const snapshot = projectForTracktionEdit(projectTrackFolderMediaStateV12(project));
	assert.ok(snapshot);
	assert.equal(snapshot.primarySequenceId, 'primary');
	assert.deepEqual(snapshot.sequences, project.sequences);
	const { edit } = buildLegacyTracktionEdit(snapshot, { timelineOnly: true });
	assert.match(edit, /name="Alternate take"/u);
	assert.match(edit, /name="Primary take"/u);
});

test('Tracktion delivery stages only the chosen sequence and its media', () => {
	const canonical = tracktionSequenceProject();
	const media = projectTrackFolderMediaStateV12({ ...canonical, primarySequenceId: 'alternate',
		selection: { ...canonical.selection, trackIds: ['primary-track'], clipIds: ['primary-clip'] },
		view: { ...canonical.view, selectedTrackIds: ['primary-track'] },
	});
	const scoped = createExportRenderProject(media);
	const snapshot = projectForTracktionEdit(scoped);
	assert.ok(snapshot);
	assert.ok(validateSoundscaperProject(snapshot));
	assert.deepEqual(snapshot.sequences.map(({ id }) => id), ['alternate']);
	assert.deepEqual(snapshot.tracks.map(({ id }) => id), ['alternate-track']);
	assert.deepEqual(snapshot.trackFolders.map(({ id }) => id), ['alternate-folder']);
	assert.deepEqual(snapshot.sources.map(({ id }) => id), ['alternate-source']);
	assert.deepEqual(snapshot.selection.trackIds, []);
	assert.deepEqual(snapshot.selection.clipIds, []);
	assert.deepEqual(snapshot.view.selectedTrackIds, []);
	assert.equal(canonical.tracks.length, 2);
	assert.equal(canonical.trackFolders.length, 2);
	const { edit } = buildLegacyTracktionEdit(snapshot, { timelineOnly: true });
	assert.match(edit, /name="Alternate region"/u);
	assert.doesNotMatch(edit, /Primary take/u);
	const missingPrimary = inheritTrackFolderMediaStateProjectionV12(scoped, { ...scoped, primarySequenceId: 'primary' });
	assert.equal(projectForTracktionEdit(missingPrimary), null);
});
