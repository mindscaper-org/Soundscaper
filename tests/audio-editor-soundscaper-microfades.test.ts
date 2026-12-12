/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { createAddClipCommand, prepareSplitCommand } from '../src/common/editor/commands.js';
import type { AudioEditorCommand } from '../src/common/editor/commands/protocol.ts';
import { createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { withSoundscaperDefaultMicrofades } from '../src/soundscaper/editor-project-default-microfades.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

const NOW = '2026-09-22T00:00:00.000Z';

function project() {
	return createSoundscaperProject({
		id: 'microfades', sampleRate: 48_000, now: NOW,
		sources: [createAudioSource({
			id: 'source', storageKey: 'source', name: 'Source', frameCount: 48_000,
			channelCount: 1, sampleRate: 48_000, originalSampleRate: 48_000,
		})],
		tracks: [createAudioTrack({ id: 'track', name: 'Audio' })],
	});
}

const CLIP = createAddClipCommand('track', {
	id: 'clip', sourceId: 'source', durationFrames: 24_000, sourceDurationFrames: 24_000,
});

test('Soundscaper applies the preference to imported and split clips', () => {
	const initial = project();
	const created = applySoundscaperProjectCommand(initial, CLIP, {
		now: NOW, microfadeNewClips: true,
	});
	assert.equal(created.clips[0].fadeInFrames, 96);
	assert.equal(created.clips[0].fadeOutFrames, 96);
	const split = applySoundscaperProjectCommand(created, prepareSplitCommand('clip', 12_000, () => 'right') as AudioEditorCommand, {
		now: NOW, microfadeNewClips: true,
	});
	assert.deepEqual(split.clips.map(({ fadeInFrames, fadeOutFrames }) => [fadeInFrames, fadeOutFrames]), [
		[96, 96], [96, 96],
	]);
});

test('Soundscaper leaves new clips unfaded when the preference is off', () => {
	const created = applySoundscaperProjectCommand(project(), CLIP, {
		now: NOW, microfadeNewClips: false,
	});
	assert.equal(created.clips[0].fadeInFrames, 0);
	assert.equal(created.clips[0].fadeOutFrames, 0);
});

test('default microfades copy only the changed clip and its containing document path', () => {
	const initial = applySoundscaperProjectCommand(project(), CLIP, { now: NOW });
	const added = applySoundscaperProjectCommand(initial, createAddClipCommand('track', {
		id: 'second', sourceId: 'source', timelineStartFrame: 24_000, durationFrames: 24_000, sourceDurationFrames: 24_000,
	}), { now: NOW });
	const updated = withSoundscaperDefaultMicrofades(initial, added);
	assert.equal(updated.clips[1]?.fadeInFrames, 96);
	assert.equal(added.clips[1]?.fadeInFrames, 0);
	assert.equal(updated.clips[0], added.clips[0]);
	assert.equal(updated.sources, added.sources);
	assert.equal(updated.tracks, added.tracks);
});

test('ordinary edits skip microfade projection when every audio edge already has a fade', () => {
	const initial = applySoundscaperProjectCommand(project(), CLIP, { now: NOW, microfadeNewClips: true });
	const renamed = applySoundscaperProjectCommand(initial, { type: 'project/rename', title: 'Mixed' }, { now: NOW });
	let beforeClipReads = 0;
	const observed = new Proxy(initial, {
		get(target, property, receiver) {
			if (property === 'clips') beforeClipReads += 1;
			return Reflect.get(target, property, receiver);
		},
	});
	assert.strictEqual(withSoundscaperDefaultMicrofades(observed, renamed), renamed);
	assert.equal(beforeClipReads, 0);
});

test('ordinary edits skip microfade projection for an unchanged unfaded source window', () => {
	const initial = applySoundscaperProjectCommand(project(), CLIP, { now: NOW });
	const renamed = applySoundscaperProjectCommand(initial, { type: 'project/rename', title: 'Mixed' }, { now: NOW });
	let timelineReads = 0;
	const observe = (value: typeof initial): typeof initial => ({
		...value,
		clips: value.clips.map(clip => new Proxy(clip, {
			get(target, property, receiver) {
				if (property === 'timelineStartFrame') timelineReads += 1;
				return Reflect.get(target, property, receiver) as unknown;
			},
		})),
	});
	const after = observe(renamed);
	assert.strictEqual(withSoundscaperDefaultMicrofades(observe(initial), after), after);
	assert.equal(timelineReads, 0);
});

test('a new clip receives fades without projecting unrelated clips that have both fades', () => {
	const initial = applySoundscaperProjectCommand(project(), CLIP, { now: NOW, microfadeNewClips: true });
	const added = applySoundscaperProjectCommand(initial, createAddClipCommand('track', {
		id: 'second', sourceId: 'source', timelineStartFrame: 24_000, durationFrames: 24_000, sourceDurationFrames: 24_000,
	}), { now: NOW });
	let previousSourceReads = 0;
	const observed = { ...initial, clips: initial.clips.map(clip => new Proxy(clip, {
		get(target, property, receiver) {
			if (property === 'sourceStartFrame') previousSourceReads += 1;
			return Reflect.get(target, property, receiver);
		},
	})) };
	const updated = withSoundscaperDefaultMicrofades(observed, added);
	assert.equal(updated.clips[1]?.fadeInFrames, 96);
	assert.equal(previousSourceReads, 0);
});
