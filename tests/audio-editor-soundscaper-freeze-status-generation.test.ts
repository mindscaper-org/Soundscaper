/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { AudioTrackFreezeCoordinatorCommandV21 } from '../src/common/editor/audio-track-freeze-coordinator-v21.ts';
import { EditorProjectGeneration } from '../src/common/editor/controller/shared/lifecycle.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperAudioFreezeActions } from '../src/soundscaper/editor-audio-track-freeze-actions.ts';
import { createSoundscaperAudioTrackFreezePlaybackService } from '../src/soundscaper/editor-audio-track-freeze-playback.ts';
import { createSoundscaperPlaybackProjectService } from '../src/soundscaper/editor-project-playback.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';
import { deferred as createTestDeferred } from './helpers/async-test-control.ts';

void test('a pending Freeze does not own the same track in a replacement document', async context => {
	const store = createSoundscaperEphemeralProjectStore();
	const playback = createSoundscaperAudioTrackFreezePlaybackService(createSoundscaperPlaybackProjectService(), store);
	context.after(async () => { playback.dispose(); await store.close(); });
	const source = createAudioSource({ id: 'voice-source', frameCount: 8, sampleRate: 48_000, channelCount: 1 });
	const clip = createAudioClip({ id: 'voice-clip', sourceId: source.id, durationFrames: 8 });
	const track = createAudioTrack({ id: 'voice', clipIds: [clip.id] });
	const writer = await store.beginSourceWrite(source.storageKey, source);
	await writer.write([createFixtureSamples(8, (frame) => frame / 8)]);
	await writer.commit();

	const first = createSoundscaperProject({ id: 'freeze-opening-project', tracks: [track], clips: [clip], sources: [source] });
	let current = first;
	const generation = new EditorProjectGeneration();
	generation.activate(first.id);
	const waiting = deferred();
	const prepareStarted = deferred();
	const binding = createSoundscaperAudioFreezeActions({ store, playback }, {
		get project() { return current; },
		captureProjectGeneration: generation.capture.bind(generation),
		assertProjectGeneration: generation.assertCurrent.bind(generation),
		actions: { edit: { commit() { throw new Error('an old Freeze unexpectedly attempted publication'); } } },
	}, {
		async prepareProject() { prepareStarted.resolve(); await waiting.promise; },
		createRenderEngine() { throw new Error('an old Freeze unexpectedly attempted to render'); },
		createId: () => 'retired-freeze',
	});
	const oldFreeze = binding.actions.freeze(track.id);
	const stale = assert.rejects(oldFreeze, { name: 'AbortError' });
	try {
		await prepareStarted.promise;
		assert.equal(binding.actions.getStatus(track.id), 'verifying');
		assert.equal(binding.actions.getStatus('elsewhere'), 'unknown');

		current = createSoundscaperProject({ ...first, id: 'alternate-project' });
		generation.activate(current.id);
		assert.equal(binding.actions.getStatus(track.id), 'none');

		current = createSoundscaperProject({ ...first, title: 'Reopened before the old Freeze completed' });
		generation.activate(current.id);
		assert.equal(binding.actions.getStatus(track.id), 'none');
	} finally {
		generation.invalidate();
		waiting.resolve();
		await stale;
		await binding.dispose();
	}
	assert.equal((await store.getSourceMetadata('retired-freeze')) ?? null, null);
});

void test('a Freeze started during preparation owns the render and retires the older request', async context => {
	const store = createSoundscaperEphemeralProjectStore();
	const playback = createSoundscaperAudioTrackFreezePlaybackService(createSoundscaperPlaybackProjectService(), store);
	context.after(async () => { playback.dispose(); await store.close(); });
	const source = createAudioSource({ id: 'voice-source', frameCount: 8, sampleRate: 48_000, channelCount: 1 });
	const clip = createAudioClip({ id: 'voice-clip', sourceId: source.id, durationFrames: 8 });
	const track = createAudioTrack({ id: 'voice', clipIds: [clip.id] });
	const pcm = Float32Array.of(0, -0, 0.125, -0.25, 0.5, 0.75, -0.5, 0.25);
	const writer = await store.beginSourceWrite(source.storageKey, source);
	await writer.write([pcm]);
	await writer.commit();
	let project = createSoundscaperProject({ id: 'freeze-preparation', tracks: [track], clips: [clip], sources: [source] });
	let newer: Promise<unknown> | undefined;
	let initialPreparation = true;
	let published = 0;
	let renders = 0;
	const releaseNewer = deferred();
	const binding = createSoundscaperAudioFreezeActions({ store, playback }, {
		get project() { return project; },
		actions: { edit: { commit(command: AudioTrackFreezeCoordinatorCommandV21) {
			published += 1;
			project = applySoundscaperProjectCommand(project, command);
			return project;
		} } },
	}, {
		prepareProject() {
			if (!initialPreparation) return releaseNewer.promise;
			initialPreparation = false;
			newer = binding.actions.refresh(track.id);
			void newer.catch(() => undefined);
		},
		createId: () => `freeze-take-${renders + 1}`,
		createRenderEngine: () => ({
			loadProject() { /* The fixture returns known rendered PCM. */ },
			async renderTrack() { renders += 1; return { channels: [pcm] }; },
			async dispose() { /* No external engine handles. */ },
		}),
	});

	try {
		await assert.rejects(binding.actions.freeze(track.id), {
			name: 'AbortError', message: 'A newer audio freeze operation replaced this task.',
		});
		assert.ok(newer);
		assert.equal(renders, 0);
		assert.equal(published, 0);
		assert.equal(binding.actions.getStatus(track.id), 'verifying');
		releaseNewer.resolve();
		await newer;
		assert.equal(renders, 1);
		assert.equal(published, 1);
		assert.equal(binding.actions.getStatus(track.id), 'fresh');
		const derived = await store.readSourceChunk('freeze-take-1', 0);
		assert.deepEqual(derived?.channels[0], pcm);
	} finally {
		releaseNewer.resolve();
		await newer?.catch(() => undefined);
		await binding.dispose();
	}
});

function deferred(): { promise: Promise<void>; resolve: () => void } {
	const { promise, resolve } = createTestDeferred<void>();
	return { promise, resolve };
}
