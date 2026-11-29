/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readTracktionLiveEdit, tracktionLiveClipMove } from '../src/soundscaper/tracktion-editor-edit.ts';

const project = createSoundscaperProject({
	sampleRate: 48_000,
	sources: [{ id: 'source', channelCount: 1, frameCount: 48_000, storageKey: 'original-audio' }],
	tracks: [{ id: 'track', type: 'audio', clipIds: ['first', 'second'] }],
	clips: [
		{ id: 'first', sourceId: 'source', timelineStartFrame: 0, sourceDurationFrames: 48_000, durationFrames: 48_000, title: 'The "first" <clip>' },
		{ id: 'second', sourceId: 'source', timelineStartFrame: 96_000, sourceDurationFrames: 48_000, durationFrames: 48_000 },
	],
});

function snapshot(input: unknown) {
	const staged = readTracktionLiveEdit(input);
	assert.ok(staged);
	return staged.liveEdit;
}

test('isolates one same-track WaveClip placement and reuses its Tracktion IDs for later moves', () => {
	const change = (start: number) => snapshot({ ...project, clips: project.clips.map(clip =>
		clip.id === 'first' ? { ...clip, timelineStartFrame: start } : clip) });
	const first = change(0), second = change(12_000), third = change(24_000);
	const move = tracktionLiveClipMove(first, second);
	assert.deepEqual(move, { kind: 'moveClip', clipId: '4', trackId: '2', start: 12_000 });
	assert.deepEqual(tracktionLiveClipMove(second, third), { ...move, start: 24_000 });
	assert.equal(tracktionLiveClipMove(third, third), 'unchanged');
});

test('rebuilds when the move changes crossfades, moves another clip, or changes source media or mix', () => {
	const first = snapshot(project);
	for (const replacement of [
		{ ...project, clips: project.clips.map(clip => clip.id === 'first' ? { ...clip, timelineStartFrame: 72_000 } : clip) },
		{ ...project, clips: project.clips.map(clip => ({ ...clip, timelineStartFrame: (clip.timelineStartFrame ?? 0) + 1_200 })) },
		{ ...project, sources: project.sources.map(source => ({ ...source, storageKey: 'different-audio' })) },
		{ ...project, master: { ...project.master, gain: .5 } },
	]) assert.equal(tracktionLiveClipMove(first, snapshot(replacement)), null);
});
