/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { clipboardProject, createClipboardCustody } from './helpers/clipboard-source-custody.ts';

test('Spectral Delete on an exact clip selection preserves samples outside its time rectangle', async context => {
	const sampleRate = 8192;
	const frameCount = 8192;
	const clipStart = 1024;
	const selection = { startFrame: 3072, endFrame: 7168, trackIds: ['track'], clipIds: ['voice', 'later'],
		frequencyRange: { minimumFrequency: 0, maximumFrequency: sampleRate / 2 } };
	const tracks = [{ type: 'audio' as const, id: 'track', name: 'Dialogue', clipIds: ['voice', 'later', 'neighbor'] }];
	const sources = ['voice', 'later', 'neighbor'].map(id => ({ id: `${id}-pcm`, storageKey: `${id}-pcm`, sampleRate, frameCount, channelCount: 2 }));
	const clips = ['voice', 'later', 'neighbor'].map(id => ({ id, kind: 'audio' as const, sourceId: `${id}-pcm`,
		timelineStartFrame: id === 'later' ? 16_384 : clipStart, durationFrames: frameCount, sourceStartFrame: 0, sourceDurationFrames: frameCount }));
	const project = createSoundscaperProject({ id: 'spectral-time-custody', sampleRate, tracks, sources, clips, selection });
	const inputs = new Map(sources.map(({ id }, index) => [id, [3, 5].map(multiplier =>
		Float32Array.from({ length: frameCount }, (_, frame) => ((frame * multiplier + index) % 257 - 128) / 512))]));
	const { controller, open, store } = await createClipboardCustody(context);
	await open(project, inputs);
	controller.actions.timeline.setExactSelection(selection.startFrame, selection.endFrame, selection);
	assert.deepEqual(controller.project?.selection.clipIds, ['voice', 'later']);
	assert.equal(await controller.actions.spectral.delete(), true);
	const edited = clipboardProject(controller.project);
	const voice = edited.clips.find(clip => clip.id === 'voice');
	assert.ok(voice?.kind === 'audio');
	assert.notEqual(voice.sourceId, 'voice-pcm');
	assert.equal(voice.durationFrames, frameCount);
	const output = new Float32Array(frameCount);
	let written = 0;
	for await (const chunk of store.readSourceChunks(voice.sourceId)) { output.set(chunk.channels[0]!, written); written += chunk.frames; }
	assert.equal(written, frameCount);
	const editStart = selection.startFrame - clipStart;
	const editEnd = selection.endFrame - clipStart;
	const original = inputs.get('voice-pcm')![0]!;
	assert.ok(output.slice(0, editStart).every((value, frame) => value === original[frame]), 'samples before the time selection are exact');
	assert.ok(output.slice(editStart, editEnd).every(value => Math.abs(value) < 1e-6));
	assert.ok(output.slice(editEnd).every((value, frame) => value === original[editEnd + frame]), 'samples after the time selection are exact');
	assert.equal(edited.clips.find(clip => clip.id === 'later')?.sourceId, 'later-pcm');
	assert.equal(edited.clips.find(clip => clip.id === 'neighbor')?.sourceId, 'neighbor-pcm');
});
