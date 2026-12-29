/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createEffect } from '../src/common/editor/effects.js';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { soundscaperFreezeSidechainProblem } from '../src/soundscaper/editor-audio-track-freeze-sidechain.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

void test('checking a dry Freeze reads only its own clip racks', () => {
	const source = createAudioSource({ id: 'media', frameCount: 48, sampleRate: 48_000, channelCount: 1 });
	const input = createAudioClip({ id: 'voice-line', sourceId: source.id, durationFrames: 48 });
	const user = createAudioClip({ id: 'uses-voice', sourceId: source.id, durationFrames: 48,
		effects: [createEffect('audacity-auto-duck', { id: 'uses-voice-auto-duck', context: { controlTrackId: 'voice' } })] });
	const unrelated = createFixtureArray(128, (index) => createAudioClip({
		id: `guide-${String(index)}`, sourceId: source.id, durationFrames: 48, timelineStartFrame: index * 48,
		effects: [createEffect('delay', { id: `guide-delay-${String(index)}` })],
	}));
	const dry = createAudioTrack({ id: 'voice', clipIds: [input.id] });
	const guide = createAudioTrack({ id: 'guide', clipIds: [...unrelated.map(({ id }) => id), user.id] });
	const project = createSoundscaperProject({ id: 'dry-freeze-sidechain', clips: [input, ...unrelated, user],
		tracks: [dry, guide], sources: [source] });
	const voice = project.tracks.find(({ id }) => id === dry.id)!;
	let unrelatedRackReads = 0;
	const observedProject = { ...project, clips: project.clips.map(clip => clip.id === input.id ? clip : new Proxy(clip, {
		get(target, property, receiver) {
			if (property === 'effects') unrelatedRackReads += 1;
			return Reflect.get(target, property, receiver);
		},
	})) };
	assert.equal(soundscaperFreezeSidechainProblem(observedProject, voice), null);
	assert.equal(unrelatedRackReads, 0);

	const wet = createAudioTrack({ ...dry, effects: [createEffect('limiter', { id: 'voice-limiter' })] });
	assert.match(soundscaperFreezeSidechainProblem({ ...project, tracks: [wet, guide] }, wet) ?? '', /Auto Duck control track/u);
	const keyedInput = createAudioClip({ ...input, effects: [createEffect('audacity-auto-duck', {
		id: 'voice-auto-duck', context: { controlTrackId: guide.id },
	})] });
	const keyed = { ...project, clips: [keyedInput, ...unrelated, user] };
	assert.match(soundscaperFreezeSidechainProblem(keyed, voice) ?? '', /clip keyed by an Auto Duck sidechain/u);
});
