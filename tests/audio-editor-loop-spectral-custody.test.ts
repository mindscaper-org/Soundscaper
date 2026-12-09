/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createClipboardCustody } from './helpers/clipboard-source-custody.ts';

test('enabling selection follows loop retains an existing spectral band and its clip targets', async context => {
	const sampleRate = 48_000;
	const frameCount = 8192;
	const frequencyRange = { minimumFrequency: 300, maximumFrequency: 900 };
	const selection = { startFrame: 1024, endFrame: 4096, trackIds: ['voice'], clipIds: ['clip'], frequencyRange };
	const project = createSoundscaperProject({ id: 'loop-spectral-band', sampleRate,
		loop: { enabled: true, startFrame: 2048, endFrame: 6144 }, selection,
		tracks: [{ id: 'voice', type: 'audio', clipIds: ['clip'] }],
		sources: [{ id: 'source', storageKey: 'source', sampleRate, frameCount, channelCount: 1 }],
		clips: [{ id: 'clip', sourceId: 'source', kind: 'audio', timelineStartFrame: 0,
			durationFrames: frameCount, sourceStartFrame: 0, sourceDurationFrames: frameCount }],
	});
	const { controller, open } = await createClipboardCustody(context);
	await open(project, new Map([['source', [new Float32Array(frameCount)]]]));
	controller.actions.timeline.setExactSelection(selection.startFrame, selection.endFrame, selection);
	assert.equal(controller.actions.transport.toggleSelectionFollowsLoop(), true);
	const assertSelection = (startFrame: number, endFrame: number) => {
		const actual = controller.project?.selection;
		assert.deepEqual([actual?.startFrame, actual?.endFrame], [startFrame, endFrame]);
		assert.deepEqual(actual?.frequencyRange, frequencyRange);
		assert.deepEqual(actual?.trackIds, ['voice']);
		assert.deepEqual(actual?.clipIds, ['clip']);
	};
	assertSelection(2048, 6144);
	controller.actions.transport.setLoopRegion(3072, 7168);
	assertSelection(3072, 7168);
});
