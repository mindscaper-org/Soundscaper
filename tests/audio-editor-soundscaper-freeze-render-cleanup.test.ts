/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fixtureSha256 } from './helpers/fixture-sha256.ts';
import test from 'node:test';

import { normalizeAudioTrackFreezeV1 } from '../src/common/editor/audio-track-freeze-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { SOURCE_CHUNK_FRAMES } from '../src/common/editor/source-pcm-contract.ts';
import { createSoundscaperAudioFreezeActions } from '../src/soundscaper/editor-audio-track-freeze-actions.ts';
import { hashFreezeBody, renderFreezeBody, stageFreezeSource, type FreezeStore } from '../src/soundscaper/editor-audio-track-freeze-render.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

test('Track Freeze hashes native stereo output without intermediate Float32 chunk views', async context => {
	const { controller, store, playback, native, open } = await audioRenderCustody(context);
	const frameCount = SOURCE_CHUNK_FRAMES * 3 + 13;
	const left = createFixtureSamples(frameCount, (frame) => (frame % 23 - 11) / 16);
	const right = createFixtureSamples(frameCount, (frame) => frame % 2 === 0 ? -0 : 0.125);
	const source = createAudioSource({ id: 'stereo-voice', sampleRate: 48_000, frameCount, channelCount: 2 });
	const clip = createAudioClip({ id: 'voice-clip', sourceId: source.id, durationFrames: frameCount });
	const track = createAudioTrack({ id: 'voice', clipIds: [clip.id] });
	const project = createSoundscaperProject({ id: 'freeze-hash-chunks', sources: [source], clips: [clip], tracks: [track] });
	await open(project, new Map([[source.id, [left, right]]]));
	const reference = await renderFreezeBody(store, controller, native.createEngine, {
		project: clipboardProject(controller.project), trackId: track.id, sampleRate: 48_000, renderStartFrame: 0, renderFrameCount: frameCount,
	});
	const expected = createHash('sha256');
	for (let start = 0; start < frameCount; start += SOURCE_CHUNK_FRAMES) {
		const frames = Math.min(SOURCE_CHUNK_FRAMES, frameCount - start);
		const bytes = Buffer.alloc(4 + 8 * frames);
		bytes.writeUInt32LE(frames, 0);
		for (const [channel, samples] of reference.body.channels.entries()) {
			for (let frame = 0; frame < frames; frame++) bytes.writeFloatLE(samples[start + frame]!, 4 + 4 * (channel * frames + frame));
		}
		expected.update(bytes);
	}
	const subarray = Float32Array.prototype.subarray;
	let hashViews = 0;
	const observe = context.mock.method(Float32Array.prototype, 'subarray', function (this: Float32Array, start?: number, end?: number) {
		if (this.length === frameCount && new Error().stack?.includes('at hashFreezeBody')) hashViews += 1;
		return subarray.call(this, start, end);
	});
	const freeze = createSoundscaperAudioFreezeActions({ store, playback }, controller, { createRenderEngine: native.createEngine });
	try { await freeze.actions.freeze(track.id); }
	finally { observe.mock.restore(); await freeze.dispose(); }
	const frozen = clipboardProject(controller.project);
	const frozenTrack = frozen.tracks.find(({ id }) => id === track.id);
	assert.ok(frozenTrack?.type === 'audio' && frozenTrack.audioFreeze);
	const frozenState = normalizeAudioTrackFreezeV1(frozenTrack.audioFreeze);
	const rendered = frozen.sources.find(({ id }) => id === frozenState.derivedSourceId);
	assert.ok(rendered?.kind === 'audio');
	assert.equal(rendered.contentSha256, expected.digest('hex'));
	assertPcmChannelsEqual(await readCustodyPcm(store, rendered), reference.body.channels, 'four persisted stereo chunks');
	assertPcmChannelsEqual(await readCustodyPcm(store, source), [left, right], 'untouched source PCM');
	assert.equal(hashViews, 0);
});

test('a late freeze render gives cancellation precedence over returning PCM', async () => {
	const source = createAudioSource({ id: 'late-source', frameCount: 8, channelCount: 1, sampleRate: 48_000 });
	const clip = createAudioClip({ id: 'late-clip', sourceId: source.id, durationFrames: 8 });
	const track = createAudioTrack({ id: 'late-track', clipIds: [clip.id] });
	const project = createSoundscaperProject({ sources: [source], clips: [clip], tracks: [track] });
	const abort = new AbortController();
	const reason = new DOMException('Freeze canceled', 'AbortError');
	let disposed = false;
	const store = {
		getSourceMetadata: async () => ({ id: source.id, frameCount: 8, channelCount: 1, sampleRate: 48_000, chunkFrames: 65_536 }),
		readSourceChunk: async () => ({ index: 0, frames: 8, channels: [new Float32Array(8)] }),
	} as unknown as FreezeStore;
	await assert.rejects(renderFreezeBody(store, { project }, () => ({
		loadProject: () => undefined,
		renderTrack: async () => { abort.abort(reason); return { channels: [new Float32Array(8)] }; },
		dispose: async () => { disposed = true; },
	}), { project, trackId: track.id, renderStartFrame: 0, renderFrameCount: 8, sampleRate: 48_000, signal: abort.signal }),
	(error: unknown) => error === reason);
	assert.equal(disposed, true);
});

test('freeze staging preserves an underlying write error when cleanup also fails', async () => {
	const writeFailure = new Error('write failed');
	const cleanupFailure = new Error('cleanup failed');
	const store = {
		beginSourceWrite: async () => ({
			write: () => { throw writeFailure; },
			abort: () => { throw cleanupFailure; },
		}),
	} as unknown as FreezeStore;
	await assert.rejects(stageFreezeSource(store, {
		sourceId: 'staged-freeze', contentSha256: '1'.repeat(64), frameCount: 1, sampleRate: 48_000, channelCount: 1,
		body: { channels: [Float32Array.of(0.5)], frameCount: 1, sampleRate: 48_000 },
	}), (error: unknown) => error instanceof AggregateError && error.cause === cleanupFailure
		&& error.errors[0] === writeFailure && error.errors[1] === cleanupFailure);
});

for (const timing of ['before staging', 'during the last write']) test(`freeze releases writer custody when canceled ${timing}`, async () => {
	const abort = new AbortController();
	const reason = new DOMException('Freeze canceled', 'AbortError');
	const calls: string[] = [];
	const store = {
		beginSourceWrite: async () => {
			calls.push('begin');
			return {
				write: () => { calls.push('write'); abort.abort(reason); return Promise.resolve(); },
				abort: async () => { calls.push('abort'); },
			};
		},
	} as unknown as FreezeStore;
	if (timing === 'before staging') abort.abort(reason);
	await assert.rejects(stageFreezeSource(store, {
		sourceId: 'staged-freeze', contentSha256: '1'.repeat(64), frameCount: 1, sampleRate: 48_000, channelCount: 1,
		body: { channels: [Float32Array.of(0.5)], frameCount: 1, sampleRate: 48_000 }, signal: abort.signal,
	}), (error: unknown) => error === reason);
	assert.deepEqual(calls, timing === 'before staging' ? [] : ['begin', 'write', 'abort']);
});

test('freeze hashes stored PCM bits without re-encoding a signaling NaN', () => {
	const words = Uint32Array.of(0x3f800000, 0x7f800123, 0x80000000, 0x40000000);
	const channels = [new Float32Array(words.buffer).subarray(1, 3)];
	const stored = Buffer.from('020000002301807f00000080', 'hex');
	const expected = fixtureSha256(stored);
	assert.equal(hashFreezeBody({ channels, frameCount: 2, sampleRate: 48_000 }), expected);
});

test('freeze render retires stored source readers when engine disposal throws synchronously', async () => {
	const source = createAudioSource({
		id: 'voice-source', storageKey: 'pcm:voice', contentSha256: '0'.repeat(64),
		frameCount: 8, channelCount: 1, sampleRate: 48_000, originalSampleRate: 48_000,
		sampleFormat: 'float32', chunkFrames: 65_536,
	});
	const clip = createAudioClip({
		id: 'voice-clip', sourceId: source.id, title: 'Voice', timelineStartFrame: 12,
		durationFrames: 8, sourceStartFrame: 0, sourceDurationFrames: 8,
	});
	const track = createAudioTrack({ id: 'voice', name: 'Voice', clipIds: [clip.id], effects: [] });
	const project = createSoundscaperProject({
		id: 'freeze-cleanup-project', title: 'Freeze cleanup', now: '2026-08-14T12:00:00.000Z',
		sources: [source], clips: [clip], tracks: [track],
		sequences: [{ id: 'main-sequence', trackIds: [track.id] }], primarySequenceId: 'main-sequence',
	});
	const events: string[] = [];
	const engineFailure = new Error('engine reader retirement failed');
	const store = {
		getSourceMetadata: async () => ({
			id: 'pcm:voice', sourceToken: 'source-token', storage: 'test', frameCount: 8,
			channelCount: 1, sampleRate: 48_000, chunkFrames: 65_536,
		}),
		readSourceChunk: async () => ({ index: 0, frames: 8, channels: [new Float32Array(8)] }),
		openSourceReadSession: () => ({
			chunk: async () => ({ index: 0, frames: 8, channels: [new Float32Array(8)] }),
			release: async () => { events.push('source-reader-released'); },
		}),
	} as unknown as FreezeStore;
	let provider: Readonly<{ readStorageChunk(index: number): Promise<unknown> }> | undefined;
	const createEngine = () => ({
		loadProject(_project: unknown, _buffers: unknown, options?: Readonly<{ chunkSources?: ReadonlyMap<string, typeof provider> }>) {
			provider = options?.chunkSources?.get('voice-source');
		},
		async renderTrack() {
			assert.ok(provider);
			await provider.readStorageChunk(0);
			return { channels: [new Float32Array(8)] };
		},
		dispose() { events.push('engine-dispose'); throw engineFailure; },
	});

	await assert.rejects(
		renderFreezeBody(store, { project }, createEngine, {
			project, trackId: 'voice', renderStartFrame: 12, renderFrameCount: 8, sampleRate: 48_000,
		}),
		(error: unknown) => error instanceof AggregateError && error.errors[0] === engineFailure,
	);
	assert.deepEqual(events, ['engine-dispose', 'source-reader-released']);
});

test('freeze prepares a pitched clip and installs its source resolver before rendering', async () => {
	const source = createAudioSource({
		id: 'tone-source', storageKey: 'tone-source', contentSha256: '1'.repeat(64),
		frameCount: 8, channelCount: 1, sampleRate: 48_000,
		originalSampleRate: 48_000, sampleFormat: 'float32', chunkFrames: 65_536,
	});
	const clip = createAudioClip({
		id: 'tone-clip', sourceId: source.id, timelineStartFrame: 0,
		sourceStartFrame: 0, sourceDurationFrames: 8, durationFrames: 8,
		pitchCents: 1_200,
	});
	const project = createSoundscaperProject({
		id: 'pitched-freeze', title: 'Pitched freeze', now: '2026-08-14T12:00:00.000Z',
		sources: [source], clips: [clip], tracks: [createAudioTrack({
			id: 'tone', clipIds: [clip.id], effects: [],
		})],
		sequences: [{ id: 'main-sequence', trackIds: ['tone'] }],
		primarySequenceId: 'main-sequence',
	});
	const events: string[] = [];
	const store = {
		getSourceMetadata: async () => ({ id: source.id, frameCount: 8, channelCount: 1,
			sampleRate: 48_000, chunkFrames: 65_536 }),
		readSourceChunk: async () => ({ index: 0, frames: 8, channels: [new Float32Array(8)] }),
	} as unknown as FreezeStore;
	let resolver: ((value: unknown) => unknown) | undefined;
	const engine = {
		setSourceResolver(value: (clipValue: unknown) => unknown) { events.push('resolver'); resolver = value; },
		loadProject() { events.push('load'); },
		async renderTrack() {
			events.push('render');
			assert.ok(resolver);
			assert.ok(resolver(clip));
			return { channels: [new Float32Array(8)] };
		},
		dispose() { events.push('dispose'); },
	};
	await renderFreezeBody(store, { project }, () => engine as never, {
		project, trackId: 'tone', renderStartFrame: 0, renderFrameCount: 8, sampleRate: 48_000,
	}, {
		prepareTimePitchCaches: async (renderProject) => {
			events.push('prepare');
			assert.equal((renderProject.clips as typeof project.clips)[0]?.pitchCents, 1_200);
		},
		sourceResolver: () => ({ buffer: {} as AudioBuffer }),
	});
	assert.deepEqual(events, ['prepare', 'resolver', 'load', 'render', 'dispose']);
	await assert.rejects(renderFreezeBody(store, { project }, () => engine as never, {
		project, trackId: 'tone', renderStartFrame: 0, renderFrameCount: 8, sampleRate: 48_000,
	}), /time\/pitch render.*unavailable/iu);
});
