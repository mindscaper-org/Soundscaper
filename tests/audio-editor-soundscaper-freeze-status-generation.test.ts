/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { EditorProjectGeneration } from '../src/common/editor/controller/shared/lifecycle.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperAudioFreezeActions } from '../src/soundscaper/editor-audio-track-freeze-actions.ts';
import { createSoundscaperAudioTrackFreezePlaybackService } from '../src/soundscaper/editor-audio-track-freeze-playback.ts';
import { createSoundscaperPlaybackProjectService } from '../src/soundscaper/editor-project-playback.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

void test('a pending Freeze does not own the same track in a replacement document', async context => {
	const store = createSoundscaperEphemeralProjectStore();
	const playback = createSoundscaperAudioTrackFreezePlaybackService(createSoundscaperPlaybackProjectService(), store);
	context.after(async () => { playback.dispose(); await store.close(); });
	const source = createAudioSource({ id: 'voice-source', frameCount: 8, sampleRate: 48_000, channelCount: 1 });
	const clip = createAudioClip({ id: 'voice-clip', sourceId: source.id, durationFrames: 8 });
	const track = createAudioTrack({ id: 'voice', clipIds: [clip.id] });
	const writer = await store.beginSourceWrite(source.storageKey, source);
	await writer.write([Float32Array.from({ length: 8 }, (_, frame) => frame / 8)]);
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

function deferred(): { promise: Promise<void>; resolve: () => void } {
	let resolve!: () => void;
	const promise = new Promise<void>(ready => { resolve = ready; });
	return { promise, resolve };
}
