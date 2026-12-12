/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { renderFreezeBody } from '../src/soundscaper/editor-audio-track-freeze-render.ts';
import { createSoundscaperProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

void test('the offline Freeze projection reuses admitted automation without recompiling other racks', async context => {
	const samples = Float32Array.of(0.125, -0, -0.5, 0.75);
	const source = createAudioSource({ id: 'voice-source', sampleRate: 48_000, frameCount: samples.length, channelCount: 1 });
	const clip = createAudioClip({ id: 'voice-clip', sourceId: source.id, durationFrames: samples.length });
	const filter = { id: 'same-local-filter', type: 'highpass', enabled: true, params: { frequency: 1_000, q: 1 } };
	const guideIds = Array.from({ length: 16 }, (_, index) => `guide-${index}`);
	const trackIds = ['voice', ...guideIds];
	const project = createSoundscaperProject({
		id: 'offline-freeze-automation', sources: [source], clips: [clip],
		tracks: trackIds.map(id => createAudioTrack({ id, clipIds: id === 'voice' ? [clip.id] : [], effects: [filter] })),
		automationLanes: trackIds.map(trackId => ({
			id: `${trackId}-lane`, timebase: 'absolute-samples',
			address: { kind: 'effect', strip: { kind: 'track', id: trackId }, effectId: filter.id, parameterId: 'frequency' },
			points: Array.from({ length: 256 }, (_, position) => ({ id: `step-${position}`, position, value: 1_000 + position })),
			segments: Array.from({ length: 255 }, () => ({ kind: 'hold' })),
		})),
	});
	const store = createSoundscaperProjectStore({ indexedDB: null, preferOpfs: false });
	context.after(async () => { await store.close(); });
	const writer = await store.beginSourceWrite(source.storageKey, source);
	await writer.write([samples]);
	await writer.commit();
	const [voiceLane, ...guideLanes] = project.automationLanes;
	const guides = new Set<object>(guideLanes);
	const getDescriptor = Object.getOwnPropertyDescriptor;
	let preparingRender = false;
	let guidePointReads = 0;
	context.mock.method(Object, 'getOwnPropertyDescriptor', (target: object, key: PropertyKey) => {
		if (preparingRender && key === 'points' && guides.has(target)) guidePointReads += 1;
		return getDescriptor(target, key);
	});

	const rendered = await renderFreezeBody(store, { project }, () => {
		preparingRender = true;
		return {
			loadProject(document) {
				preparingRender = false;
				assert.deepEqual(document?.automationLanes, [voiceLane]);
				assert.strictEqual(document?.automationLanes?.[0], voiceLane);
			},
			async renderTrack(trackId) {
				assert.equal(trackId, 'voice');
				return { channels: [samples] };
			},
			async dispose() { /* No engine resources in this fixture. */ },
		};
	}, { project, trackId: 'voice', renderStartFrame: 0, renderFrameCount: samples.length, sampleRate: 48_000 });
	assert.deepEqual(rendered.body.channels, [samples]);
	assert.equal(guidePointReads, 0);
});
