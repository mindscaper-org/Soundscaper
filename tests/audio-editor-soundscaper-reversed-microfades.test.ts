/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareSplitCommand } from '../src/common/editor/commands/clip-link-runtime.js';
import type { AudioEditorCommand } from '../src/common/editor/commands/protocol.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

for (const reversed of [false, true]) {
	void test(`default microfades smooth the cut of an existing ${reversed ? 'reversed' : 'forward'} clip`, () => {
		const source = createAudioSource({ id: 'media', frameCount: 48_000, channelCount: 1, sampleRate: 48_000 });
		const clip = createAudioClip({ id: 'clip', sourceId: source.id, durationFrames: 24_000, sourceStartFrame: 12_000,
			sourceDurationFrames: 24_000, reversed });
		const track = createAudioTrack({ id: 'voice', clipIds: [clip.id] });
		const project = createSoundscaperProject({ id: 'microfade-reversed-split', sources: [source], clips: [clip], tracks: [track] });
		const flipped = applySoundscaperProjectCommand(project, { type: 'clip/update', clipId: clip.id, changes: { reversed: !reversed } },
			{ microfadeNewClips: true });
		assert.deepEqual(flipped.clips.map(({ reversed: direction, fadeInFrames, fadeOutFrames }) => [direction, fadeInFrames, fadeOutFrames]),
			[[!reversed, 0, 0]]);
		const command = prepareSplitCommand(clip.id, 12_000, () => 'right') as AudioEditorCommand;
		const withoutFades = applySoundscaperProjectCommand(project, command, { microfadeNewClips: false });
		const split = applySoundscaperProjectCommand(project, command, { microfadeNewClips: true });
		assert.deepEqual(split.clips.map(({ sourceStartFrame, sourceDurationFrames }) => [sourceStartFrame, sourceDurationFrames]),
			reversed ? [[24_000, 12_000], [12_000, 12_000]] : [[12_000, 12_000], [24_000, 12_000]]);
		assert.deepEqual(withoutFades.clips.map(({ fadeInFrames, fadeOutFrames }) => [fadeInFrames, fadeOutFrames]), [[0, 0], [0, 0]]);
		assert.deepEqual(split.clips.map(({ fadeInFrames, fadeOutFrames }) => [fadeInFrames, fadeOutFrames]), [[0, 96], [96, 96]]);
	});
}
