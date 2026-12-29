/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeAudioTrackFreezeV1 } from '../src/common/editor/audio-track-freeze-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperAudioFreezeActions } from '../src/soundscaper/editor-audio-track-freeze-actions.ts';
import { assertCurrentSoundscaperFreezeProject, captureSoundscaperFreezeProject } from '../src/soundscaper/editor-audio-track-freeze-currency.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { deferred } from './helpers/async-test-control.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

void test('Track Freeze checks an unrelated new snapshot once across render and publication', async context => {
	const { controller, open, native, playback, store } = await audioRenderCustody(context);
	const frameCount = 64;
	const pieces = createFixtureArray(20, (index) => {
		const source = createAudioSource({ id: `voice-${index}`, sampleRate: 48_000, frameCount, channelCount: 2 });
		const clip = createAudioClip({ id: `clip-${index}`, sourceId: source.id, durationFrames: frameCount,
			timelineStartFrame: index * frameCount });
		const pcm = [1, -0.5].map(level => new Float32Array(frameCount).fill(level * (index + 1) / 64));
		return { source, clip, pcm };
	});
	const track = createAudioTrack({ id: 'voice', clipIds: pieces.map(({ clip }) => clip.id) });
	const project = createSoundscaperProject({ id: 'freeze-matching-snapshot', sampleRate: 48_000,
		sources: pieces.map(({ source }) => source), clips: pieces.map(({ clip }) => clip), tracks: [track] });
	await open(project, new Map(pieces.map(({ source, pcm }) => [source.id, pcm])));

	const renderRead = deferred<void>();
	const continueReading = deferred<void>();
	let started = false;
	let paused = false;
	const gatedStore = new Proxy(store, { get(target, key, receiver) {
		if (key === 'getSourceMetadata') return async (...args: Parameters<typeof store.getSourceMetadata>) => {
			if (started && !paused) {
				paused = true;
				renderRead.resolve();
				await continueReading.promise;
			}
			return target.getSourceMetadata(...args);
		};
		const value: unknown = Reflect.get(target, key, receiver);
		return typeof value === 'function' ? value.bind(target) : value;
	} });
	const freeze = createSoundscaperAudioFreezeActions({ store: gatedStore, playback }, controller, {
		createRenderEngine() { started = true; return native.createEngine(); },
	});
	context.after(async () => { continueReading.resolve(); await freeze.dispose(); });
	const freezeResult = freeze.actions.freeze(track.id);
	const outcome = freezeResult.then(() => null, (error: unknown) => error);
	await Promise.race([renderRead.promise, outcome.then(error => { throw error ?? new Error('Freeze did not read its source.'); })]);
	await controller.actions.project.rename('Unrelated title edit');
	const renamed = controller.project;
	assert.ok(validateSoundscaperProject(renamed));
	assert.equal(renamed.title, 'Unrelated title edit');

	const descriptor = renamed.sources.find(({ id }) => id === pieces[0]!.source.id);
	assert.ok(descriptor);
	const set = Map.prototype.set;
	let checks = 0;
	const observed = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, id: unknown, value: unknown) {
		if (id === descriptor.id && value === descriptor) {
			const stack = new Error().stack;
			if (stack?.includes('at soundscaperFreezeRenderFingerprint') && stack.includes('at currentFingerprint')) checks += 1;
		}
		return set.call(this, id, value);
	});
	try { continueReading.resolve(); await freezeResult; }
	finally { observed.mock.restore(); }
	const committed = controller.project;
	assert.ok(validateSoundscaperProject(committed));
	assert.equal(committed.title, renamed.title);
	const frozen = committed.tracks[0];
	assert.ok(frozen?.type === 'audio' && frozen.audioFreeze);
	const frozenState = normalizeAudioTrackFreezeV1(frozen.audioFreeze);
	const derived = committed.sources.find(({ id }) => id === frozenState.derivedSourceId);
	assert.ok(derived?.kind === 'audio');
	const expected = [0, 1].map(channel => Float32Array.from(pieces.flatMap(({ pcm }) => Array.from(pcm[channel]!))));
	assert.deepEqual([frozenState.renderStartFrame, frozenState.renderFrameCount], [0, expected[0]!.length]);
	assertPcmChannelsEqual(await readCustodyPcm(store, derived), expected, 'exact stitched Freeze output');
	assertPcmChannelsEqual(await readCustodyPcm(store, pieces[0]!.source), pieces[0]!.pcm, 'untouched original PCM');
	context.diagnostic(`${checks} checks of the same changed project during native Track Freeze`);
	assert.equal(checks, 1, 'render and publication reuse the operation ticket’s verified inputs');
});

void test('a shallow frozen Freeze snapshot still checks mutable render inputs at every boundary', () => {
	const source = createAudioSource({ id: 'voice-pcm', sampleRate: 48_000, frameCount: 64, channelCount: 1 });
	const clip = createAudioClip({ id: 'voice-clip', sourceId: source.id, durationFrames: 64 });
	const track = createAudioTrack({ id: 'voice', clipIds: [clip.id] });
	const project = createSoundscaperProject({ id: 'freeze-mutable-snapshot', sampleRate: 48_000, sources: [source], clips: [clip], tracks: [track] });
	const current = Object.freeze({ ...structuredClone(project), title: 'Unrelated title edit' });
	const controller = { project: current };
	const ticket = captureSoundscaperFreezeProject(controller, project, track.id);
	assertCurrentSoundscaperFreezeProject(controller, ticket);
	assert.ok(Reflect.set(current.tracks[0]!, 'locked', true));
	assert.throws(() => assertCurrentSoundscaperFreezeProject(controller, ticket), { name: 'AbortError' });
});
