/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { selectedTrackContentRange } from '../src/common/editor/controller/track-audio/internal/selected-track-content-range.ts';

test('Select All measures a large label track and includes the origin of an empty track', () => {
	const labels = Array.from({ length: 150_000 }, (_, index) => ({ startFrame: index + 10, endFrame: index + 20 }));
	const project = {
		id: 'project', schemaVersion: 10, sampleRate: 48_000, clips: [],
		tracks: [{ id: 'labels', type: 'label', labels }, { id: 'empty', type: 'audio', clipIds: [] }],
		selection: { startFrame: 0, endFrame: 0 },
	};
	const emptyDuration = () => { throw new Error('the project has authored content'); };
	assert.deepEqual(selectedTrackContentRange(project, ['labels'], emptyDuration), { startFrame: 10, endFrame: 150_019 });
	assert.deepEqual(selectedTrackContentRange(project, ['labels', 'empty'], emptyDuration, { nativeAll: true }), {
		startFrame: 0, endFrame: 150_019,
	});
});
