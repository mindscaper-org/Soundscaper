/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperAudioFreezeActions } from '../src/soundscaper/editor-audio-track-freeze-actions.ts';
import { createFreezeRackAutomationSelector } from '../src/soundscaper/editor-audio-track-freeze-automation.ts';
import { createSoundscaperAudioTrackFreezePlaybackService } from '../src/soundscaper/editor-audio-track-freeze-playback.ts';
import { renderFreezeBody } from '../src/soundscaper/editor-audio-track-freeze-render.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperPlaybackProjectService } from '../src/soundscaper/editor-project-playback.ts';
import { createSoundscaperEphemeralProjectStore, createSoundscaperProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { cloneSoundscaperProject, createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

void test('the offline Freeze projection reuses admitted automation without recompiling other racks', async context => {
	const samples = Float32Array.of(0.125, -0, -0.5, 0.75);
	const source = createAudioSource({ id: 'voice-source', sampleRate: 48_000, frameCount: samples.length, channelCount: 1 });
	const clip = createAudioClip({ id: 'voice-clip', sourceId: source.id, durationFrames: samples.length });
	const filter = { id: 'same-local-filter', type: 'highpass', enabled: true, params: { frequency: 1_000, q: 1 } };
	const guideIds = createFixtureArray(16, (index) => `guide-${index}`);
	const trackIds = ['voice', ...guideIds];
	const project = createSoundscaperProject({
		id: 'offline-freeze-automation', sources: [source], clips: [clip],
		tracks: trackIds.map(id => createAudioTrack({ id, clipIds: id === 'voice' ? [clip.id] : [], effects: [filter] })),
		automationLanes: trackIds.map(trackId => ({
			id: `${trackId}-lane`, timebase: 'absolute-samples',
			address: { kind: 'effect', strip: { kind: 'track', id: trackId }, effectId: filter.id, parameterId: 'frequency' },
			points: createFixtureArray(256, (position) => ({ id: `step-${position}`, position, value: 1_000 + position })),
			segments: createFixtureArray(255, () => ({ kind: 'hold' })),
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

void test('reopened Freeze playback skips recompiling admitted automation on another rack', async context => {
	const sampleRate = 48_000;
	const samples = Float32Array.of(0.125, -0, -0.5, 0.75);
	const source = createAudioSource({ id: 'samples', sampleRate, frameCount: samples.length, channelCount: 1 });
	const clip = createAudioClip({ id: 'voice-clip', sourceId: source.id, durationFrames: samples.length });
	const trackIds = ['voice', ...createFixtureArray(12, (index) => `guide-${index}`)];
	const filter = { id: 'rack-filter', type: 'highpass', enabled: true, params: { frequency: 1_000, q: 1 } };
	let current = createSoundscaperProject({ id: 'freeze-playback-automation', sources: [source], clips: [clip],
		tracks: trackIds.map(id => createAudioTrack({ id, clipIds: id === 'voice' ? [clip.id] : [], effects: [filter] })),
		automationLanes: trackIds.map(trackId => ({ id: `${trackId}-lane`, timebase: 'absolute-samples',
			address: { kind: 'effect', strip: { kind: 'track', id: trackId }, effectId: filter.id, parameterId: 'frequency' },
			points: createFixtureArray(128, (position) => ({ id: `step-${position}`, position, value: 1_000 + position })),
			segments: createFixtureArray(127, () => ({ kind: 'hold' })),
		})),
	});
	const store = createSoundscaperEphemeralProjectStore();
	const playback = createSoundscaperAudioTrackFreezePlaybackService(createSoundscaperPlaybackProjectService(), store);
	context.after(async () => { playback.dispose(); await store.close(); });
	await store.writeAudioBuffer(source.storageKey, { sampleRate, numberOfChannels: 1,
		length: samples.length, getChannelData: () => samples }, source);
	const binding = createSoundscaperAudioFreezeActions({ store, playback }, {
		get project() { return current; },
		actions: { edit: { commit(command) { current = applySoundscaperProjectCommand(current, command); return current; } } },
	}, { createId: kind => `retained-${kind}`, createRenderEngine: () => ({
		loadProject() {},
		async renderTrack(_trackId, options) {
			const output = new Float32Array(Number(options?.outputFrames));
			output.set(samples);
			return { channels: [output] };
		},
		async dispose() {},
	}) });
	try { await binding.actions.freeze('voice'); }
	finally { await binding.dispose(); }
	const reopened = cloneSoundscaperProject(current);
	await playback.prepareProjectForActivation?.(reopened);
	const [voiceLane, ...guideLanes] = reopened.automationLanes;
	assert.ok(voiceLane);
	const guides = new Set<object>(guideLanes);
	const descriptor = Object.getOwnPropertyDescriptor;
	let guidePointReads = 0;
	const observed = context.mock.method(Object, 'getOwnPropertyDescriptor', (target: object, key: PropertyKey) => {
		if (key === 'points' && guides.has(target) && new Error().stack?.includes('at indexRackAutomation')) guidePointReads += 1;
		return descriptor(target, key);
	});
	try {
		const projected = playback.projectForPlayback(reopened);
		assert.deepEqual(projected.requiredAudioSourceIds, ['retained-source']);
		assert.deepEqual(projected.project.automationLanes, guideLanes);
	} finally { observed.mock.restore(); }
	assert.equal(guidePointReads, 0);
	const damaged = { ...structuredClone(guideLanes[0]), segments: [] };
	assert.throws(() => createFreezeRackAutomationSelector([voiceLane, damaged])('voice'), /segment/iu);
});
