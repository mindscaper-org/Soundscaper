/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

void test('document admission skips folder mixer ownership checks when there are no folders', context => {
	const tracks = createFixtureArray(48, (index) => createAudioTrack({ id: `plain-track-${index}` }));
	const project = createSoundscaperProject({ id: 'plain-folder-validation', tracks });
	const trackIds = new Set(tracks.map(({ id }) => id));
	let indexed = 0;
	const add = Set.prototype.add;
	const probe = context.mock.method(Set.prototype, 'add', function (this: Set<unknown>, value: unknown) {
		if (typeof value === 'string' && trackIds.has(value) && new Error().stack?.includes('at validateFolderMixerGraphV21')) indexed += 1;
		return add.call(this, value);
	});
	try { assert.equal(validateSoundscaperProject(project), true); }
	finally { probe.mock.restore(); }
	assert.equal(indexed, 0);
	const [voice] = tracks;
	assert.ok(voice);
	const grouped = createSoundscaperProject({ id: 'folder-control', tracks: [voice], trackFolders: [{ id: 'dialogue', name: 'Dialogue' }],
		primarySequenceId: 'sequence', sequences: [{ id: 'sequence', rate: { num: 30, den: 1 }, trackIds: [voice.id],
			trackNodes: [{ kind: 'folder', id: 'dialogue', parentFolderId: null }, { kind: 'track', id: voice.id, parentFolderId: 'dialogue' }],
		}],
	});
	assert.equal(validateSoundscaperProject(grouped), true);
	const groups = grouped.mixer.groups.map(group => ({ ...group, name: 'Conflicting group name' }));
	assert.throws(() => validateSoundscaperProject({ ...grouped, mixer: { ...grouped.mixer, groups } }), /must mirror its track folder name/u);
	assert.throws(() => validateSoundscaperProject({ ...grouped, trackFolders: [] }), /folder/u);
});
