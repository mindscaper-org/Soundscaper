/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createEffect } from '../src/common/editor/effects.js';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { planFreezeRange, renderFreezeBody } from '../src/soundscaper/editor-audio-track-freeze-render.ts';
import { cloneSoundscaperProject, createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createMemoryProjectStore } from './helpers/memory-project-store.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

void test('Freeze checks rack width only for the selected track in planning and rendering', async context => {
	const sampleRate = 48_000;
	const pcm = [Float32Array.of(0.125, -0, -0.5, 0.75)];
	const voiceSource = createAudioSource({ id: 'voice-source', sampleRate, channelCount: 1, frameCount: pcm[0]!.length });
	const voiceClip = createAudioClip({ id: 'voice-clip', sourceId: voiceSource.id, durationFrames: pcm[0]!.length });
	const guides = createFixtureArray(128, (index) => {
		const source = createAudioSource({ id: `guide-source-${index}`, sampleRate, channelCount: 1, frameCount: 64 });
		const clip = createAudioClip({ id: `guide-clip-${index}`, sourceId: source.id, durationFrames: 64,
			effects: [createEffect('reverb', { params: { mix: 1, duration: 0.05 } })] });
		return { source, clip, track: createAudioTrack({ id: `guide-track-${index}`, clipIds: [clip.id] }) };
	});
	const project = cloneSoundscaperProject(createSoundscaperProject({ id: 'freeze-selected-rack-width', sampleRate,
		sources: [voiceSource, ...guides.map(({ source }) => source)], clips: [voiceClip, ...guides.map(({ clip }) => clip)],
		tracks: [createAudioTrack({ id: 'voice', clipIds: [voiceClip.id] }), ...guides.map(({ track }) => track)],
	}));
	const store = createMemoryProjectStore(context, 'freeze-rack-width-scope');
	const writer = await store.beginSourceWrite(voiceSource.storageKey, voiceSource);
	await writer.write(pcm);
	await writer.commit();
	const set = Map.prototype.set;
	let unrelatedWidthEntries = 0;
	const observed = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
		if (typeof key === 'string' && key.startsWith('guide-source-') && new Error().stack?.includes('at assertFreezeRackWidth')) {
			unrelatedWidthEntries += 1;
		}
		return set.call(this, key, value);
	});
	try {
		const range = planFreezeRange(project, 'voice');
		assert.deepEqual(range, { renderStartFrame: 0, renderFrameCount: pcm[0]!.length });
		const planned = unrelatedWidthEntries;
		const rendered = await renderFreezeBody(store, { project }, () => ({
			loadProject(document) {
				assert.equal(document?.masterChannels, 1);
				assert.deepEqual(document?.sources?.map(({ id }) => id), [voiceSource.id]);
			},
			async renderTrack(trackId) { assert.equal(trackId, 'voice'); return { channels: pcm }; },
			async dispose() {},
		}), { project, trackId: 'voice', sampleRate, ...range });
		assert.deepEqual(rendered.body.channels, pcm);
		assert.deepEqual([planned, unrelatedWidthEntries - planned], [0, 0]);
	} finally { observed.mock.restore(); }
	assert.throws(() => planFreezeRange(project, 'guide-track-1'), /matching track and effect channel widths/u);
});
