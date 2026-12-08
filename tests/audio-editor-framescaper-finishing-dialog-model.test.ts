/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { snapshotInertEditorCommand } from '../src/common/editor/commands/editor-command-snapshot.ts';
import { createFramescaperFinishingCommand, createFramescaperFinishingDialogModel } from '../src/common/editor/ui/framescaper-finishing-dialog-model.ts';
import { normalizeVideoCaptionTrackV1 } from '../src/common/editor/video-caption-track-v27.ts';
import { applyFramescaperProjectCommand } from '../src/framescaper/editor-project-commands.ts';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';

test('finishing documents ignore key-order-only collection changes', () => {
	const first = caption('caption-1', 'First');
	const second = caption('caption-2', 'Second');
	const reorderedFirst = {
		language: first.language,
		name: first.name,
		sequenceId: first.sequenceId,
		id: first.id,
		schemaVersion: first.schemaVersion,
		cues: first.cues,
		speakers: first.speakers,
		regions: first.regions,
		styles: first.styles,
	};
	const command = createFramescaperFinishingCommand('captions', {
		schemaFamily: 'framescaper', schemaVersion: 1,
		videoCaptionTracks: [first, second],
	}, JSON.stringify([reorderedFirst, { ...second, name: 'Renamed' }]));

	assert.equal(command.type, 'video-caption-track/set');
	if (command.type !== 'video-caption-track/set') assert.fail('Expected one caption command.');
	assert.equal(command.captionTrackId, 'caption-2');
	assert.equal(command.captionTrack?.name, 'Renamed');
});

test('large admitted caption documents remain editable', () => {
	const cueText = 'caption '.repeat(130);
	const cues = Array.from({ length: 5_000 }, (_, index) => ({
		schemaVersion: 1, id: `cue-${index}`, startFrame: index * 100, endFrame: index * 100 + 100,
		text: cueText, styleId: null, regionId: null, speakerId: null, words: [],
	}));
	const initial = createFramescaperProject(PROFILE, { id: 'large-caption-edit' });
	const track = { ...caption('caption-1', 'Original'), sequenceId: initial.primarySequenceId, cues };
	const project = applyFramescaperProjectCommand(PROFILE, initial, {
		type: 'video-caption-track/set', captionTrackId: track.id, expectedCaptionTrack: null, captionTrack: track,
	});
	const model = createFramescaperFinishingDialogModel({ surface: 'captions', project });
	assert.ok(model.documentText.length > 4 * 1024 * 1024);
	const command = createFramescaperFinishingCommand('captions', project, model.documentText.replace('Original', 'An edited title'));
	const submitted = snapshotInertEditorCommand(command);
	const edited = applyFramescaperProjectCommand(PROFILE, project, submitted);
	const tracks = edited.videoCaptionTracks;
	assert.ok(Array.isArray(tracks));
	const editedTrack = normalizeVideoCaptionTrackV1(tracks[0]);
	assert.equal(editedTrack.name, 'An edited title');
	assert.equal(editedTrack.cues.length, cues.length);
	assert.throws(() => applyFramescaperProjectCommand(PROFILE, edited, submitted), /expected finishing caption track is stale/u);
});

function caption(id: string, name: string) {
	return Object.freeze({
		schemaVersion: 1 as const,
		id,
		sequenceId: 'main-sequence',
		name,
		language: 'und',
		styles: Object.freeze([]),
		regions: Object.freeze([]),
		speakers: Object.freeze([]),
		cues: Object.freeze([]),
	});
}
