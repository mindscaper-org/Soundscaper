/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { computeAudioTrackFreezeDigestsV1, type AudioTrackFreezeV1 } from '../src/common/editor/audio-track-freeze-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { hashFreezeBody } from '../src/soundscaper/editor-audio-track-freeze-render.ts';
import { createSoundscaperAudioTrackFreezePlaybackService } from '../src/soundscaper/editor-audio-track-freeze-playback.ts';
import { createSoundscaperPlaybackProjectService } from '../src/soundscaper/editor-project-playback.ts';
import { createSoundscaperProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

const SAMPLE_RATE = 48_000;
const INPUT = Float32Array.of(0.125, -0, -0.5, 0.75);
const RENDER = Float32Array.of(0.125, 0, -0.25, 0.5);
const REPLACEMENT = Float32Array.of(0.5, 0, 0.25, -0.75);

for (const state of ['missing', 'changed', 'denied', 'render-replaced'] as const) {
	const failure = state === 'render-replaced' ? 'the stored render changes during linked verification' : `the linked WAV is ${state}`;
	void test(`warm Freeze retires exact playback when ${failure}`, async context => {
		const original = wav(INPUT);
		const replacement = wav(REPLACEMENT);
		const permissionError = new DOMException('The dialogue drive is no longer authorized.', 'NotAllowedError');
		let external: Blob | Error | null = original;
		let duringLinkedRead: (() => Promise<void>) | undefined;
		const store = createSoundscaperProjectStore({ indexedDB: null, preferOpfs: false,
			linkedOriginalPort: { load: async () => {
				const pending = duringLinkedRead;
				duringLinkedRead = undefined;
				await pending?.();
				if (external instanceof Error) throw external;
				return external && { blob: external, locatorRevision: 'same_linked_revision_001' };
			} },
		});
		const playback = createSoundscaperAudioTrackFreezePlaybackService(createSoundscaperPlaybackProjectService(), store);
		const { prepareProjectForActivation, prepareProjectForPlayback } = playback;
		assert.ok(prepareProjectForActivation);
		assert.ok(prepareProjectForPlayback);
		context.after(async () => { playback.dispose(); await store.close(); });
		const linked = source(`linked-dialogue-${state}`, INPUT);
		const derived = source(`frozen-dialogue-${state}`, RENDER);
		const trackId = 'dialogue';
		const clip = createAudioClip({ id: 'authored-dialogue', sourceId: linked.id, durationFrames: linked.frameCount });
		const track = createAudioTrack({ id: trackId, clipIds: [clip.id] });
		const renderRange = { renderStartFrame: 0, renderFrameCount: derived.frameCount };
		const digests = computeAudioTrackFreezeDigestsV1({ ...renderRange, sampleRate: SAMPLE_RATE,
			track, clips: [clip], sourceContentIdentities: [{ sourceId: linked.id, contentSha256: linked.contentSha256 }],
			automationLanes: [], tempoMap: null,
		});
		const freeze: AudioTrackFreezeV1 = { ...digests, ...renderRange, schemaVersion: 1,
			derivedSourceId: derived.id, capturePosition: 'post-insert-pre-strip' };
		const project = createSoundscaperProject({ id: `freeze-linked-${state}`, sources: [linked, derived], clips: [clip],
			tracks: [createAudioTrack({ ...track, audioFreeze: freeze })] });
		const binding = await store.bindLinkedAudioOriginal(project.id, linked, 'linked_dialogue_locator_01', { expectedSnapshot: original });
		const writer = await store.beginSourceWrite(derived.storageKey, derived);
		await writer.write([RENDER]);
		const storedRender = await writer.commit();
		if (state !== 'render-replaced') await store.saveProject(project);

		await prepareProjectForActivation(project);
		assert.equal(playback.getFreezeStatus(project, trackId), 'fresh');
		assert.deepEqual(playback.projectForPlayback(project).project.clips.map(({ sourceId }) => sourceId), [derived.id]);
		assert.equal(await prepareProjectForPlayback(project), false, 'healthy repeat preparation keeps the current projection');
		const generation = await store.getSourceMetadata(linked.storageKey);
		assert.equal(replacement.size, original.size);
		let replacementStored = false;
		if (state === 'render-replaced') duringLinkedRead = async () => {
			assert.ok(typeof storedRender.sourceToken === 'string');
			const changed = await store.beginSourceWrite(derived.storageKey, derived);
			await changed.write([REPLACEMENT]);
			await changed.commit({}, { ifAbsent: false, expectedSourceToken: storedRender.sourceToken });
			replacementStored = true;
		};
		else external = state === 'missing' ? null : state === 'denied' ? permissionError : replacement;
		assert.deepEqual(await store.getSourceMetadata(linked.storageKey), generation, 'the saved binding has not changed');

		const refreshed = await prepareProjectForPlayback(project);
		assert.equal(replacementStored, state === 'render-replaced');
		assert.equal(refreshed, true, 'the old frozen projection must be discarded');
		assert.equal(playback.getFreezeStatus(project, trackId), 'unknown');
		assert.deepEqual(playback.projectForPlayback(project).project.clips.map(({ sourceId }) => sourceId), [linked.id]);
		assert.deepEqual(await store.getLinkedOriginalBinding(project.id, linked.id), binding);
		assert.deepEqual(await store.loadProject(project.id), state === 'render-replaced' ? null : project);
		if (state === 'render-replaced') {
			const changed = await store.getSourceMetadata(derived.storageKey);
			assert.ok(changed && typeof changed.sourceToken === 'string');
			assert.notEqual(changed.sourceToken, storedRender.sourceToken);
			const restored = await store.beginSourceWrite(derived.storageKey, derived);
			await restored.write([RENDER]);
			await restored.commit({}, { ifAbsent: false, expectedSourceToken: changed.sourceToken });
		}
		external = original;
		assert.equal(await prepareProjectForPlayback(project), true);
		assert.equal(playback.getFreezeStatus(project, trackId), 'fresh');
		assert.deepEqual(playback.projectForPlayback(project).project.clips.map(({ sourceId }) => sourceId), [derived.id]);
	});
}

for (const cancel of [false, true]) {
	void test(`Freeze passes through or releases prepared playback evidence, cancellation=${String(cancel)}`, async context => {
		const store = createSoundscaperProjectStore({ indexedDB: null, preferOpfs: false });
		const controller = new AbortController();
		let releases = 0;
		const preparation = { release: () => { releases += 1; } };
		const playback = createSoundscaperAudioTrackFreezePlaybackService({
			...createSoundscaperPlaybackProjectService(),
			prepareProjectForActivation() {
				if (cancel) controller.abort();
				return preparation;
			},
		}, store);
		context.after(async () => { playback.dispose(); await store.close(); });
		const prepare = playback.prepareProjectForActivation;
		assert.ok(prepare);
		const pending = prepare(createSoundscaperProject({ id: 'freeze-activation' }), { signal: controller.signal });
		if (cancel) await assert.rejects(async () => pending, { name: 'AbortError' });
		else {
			assert.equal(await pending, preparation);
			assert.equal(releases, 0);
			preparation.release();
		}
		assert.equal(releases, 1);
	});
}

function source(id: string, pcm: Float32Array) {
	const body = { channels: [pcm], frameCount: pcm.length, sampleRate: SAMPLE_RATE };
	return createAudioSource({ id, sampleRate: SAMPLE_RATE, frameCount: pcm.length, channelCount: 1,
		contentSha256: hashFreezeBody(body) });
}

function wav(samples: Float32Array): Blob {
	return new Blob([Uint8Array.from(encodeWav([samples], { sampleRate: SAMPLE_RATE, float: true, bitDepth: 32, dither: false }))], { type: 'audio/wav' });
}
