/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createCaptionTimeline } from '../src/framescaper/video-export-caption-timeline.ts';

test('caption lookup preserves draw order and half-open intervals across seeks', () => {
	const cues = [
		{ startSeconds: 2, endSeconds: 3, height: 14 },
		{ startSeconds: 0, endSeconds: 2, height: 12 },
		{ startSeconds: 1, endSeconds: 4, height: 5 },
		{ startSeconds: 2, endSeconds: 2.5, height: 10 },
	];
	const timeline = createCaptionTimeline(cues);
	assert.equal(timeline.maximumHeight, 29);
	for (const seconds of [-1, 0, 0.9, 1, 1.99, 2, 2.01, 2.5, 3, 4, 5, 2, 0, 1, NaN, 4, 2.5]) {
		assert.deepEqual(timeline.at(seconds), cues.filter(cue => cue.startSeconds <= seconds && seconds < cue.endSeconds));
	}
	assert.strictEqual(timeline.at(2.5), timeline.at(2.9));
});
