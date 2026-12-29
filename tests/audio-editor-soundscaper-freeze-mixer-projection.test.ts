/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createEffect } from '../src/common/editor/effects.js';
import type { MixerEdgeV21 } from '../src/common/editor/mixer-graph-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperAudioFreezeActions } from '../src/soundscaper/editor-audio-track-freeze-actions.ts';
import { createFreezeTrackClipSelector } from '../src/soundscaper/editor-audio-track-freeze-clips.ts';
import { createSoundscaperAudioTrackFreezePlaybackService } from '../src/soundscaper/editor-audio-track-freeze-playback.ts';
import { renderFreezeBody } from '../src/soundscaper/editor-audio-track-freeze-render.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { soundscaperAudioTrackFreezeRequirementId } from '../src/soundscaper/editor-project-feature-requirements.ts';
import { createSoundscaperPlaybackProjectService } from '../src/soundscaper/editor-project-playback.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { deferred } from './helpers/async-test-control.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

void test('a verified Freeze in one project does not scan the tracks in a different project', async context => {
	const { current, playback } = await freezeFixture(context, []);
	const unrelated = createSoundscaperProject({ id: 'unrelated-freeze-session',
		tracks: createFixtureArray(64, (position) => createAudioTrack({ id: `unrelated-freeze-${position}` })),
	});
	const map = Array.prototype.map;
	let copiedTracks = 0;
	Array.prototype.map = new Proxy(map, {
		apply(target, receiver: unknown, args: unknown[]) {
			const first: unknown = Array.isArray(receiver) ? receiver[0] : null;
			if (Array.isArray(receiver) && first && typeof first === 'object' && 'id' in first && first.id === unrelated.tracks[0]?.id
				&& new Error().stack?.includes('at selectFreshAdmissions')) copiedTracks += receiver.length;
			return Reflect.apply(target, receiver, args) as unknown;
		},
	});
	try {
		for (const result of [playback.projectForPlayback(unrelated), playback.projectForAudioRenderedFallbackDelivery(unrelated),
			playback.projectForVideoRenderedFallbackDelivery(unrelated)]) {
			assert.deepEqual(result.project.tracks, unrelated.tracks);
			assert.deepEqual(result.requiredAudioSourceIds, []);
		}
	} finally { Array.prototype.map = map; }
	const copiedProject = createSoundscaperProject({ ...current, id: 'other-copy-of-frozen-session' });
	assert.deepEqual(playback.projectForPlayback(copiedProject).requiredAudioSourceIds, []);
	assert.deepEqual(playback.projectForPlayback(current).requiredAudioSourceIds, ['retained-source']);
	assert.equal(copiedTracks, 0);
});

void test('replacing a Freeze playback check stops the older check before it reads the render', async context => {
	const { current, store, source } = await freezeFixture(context, []);
	const render = current.sources.find(({ id }) => id === 'retained-source');
	assert.ok(render?.kind === 'audio');
	const entered = deferred<void>();
	const release = deferred<void>();
	let held = false;
	let renderReads = 0;
	const watched = new Proxy(store, { get(target, key, receiver) {
		if (key === 'getSourceMetadata') return async (storageKey: string) => {
			if (storageKey === source.storageKey && !held) {
				held = true;
				entered.resolve();
				await release.promise;
			}
			if (storageKey === render.storageKey) renderReads++;
			return target.getSourceMetadata(storageKey);
		};
		const value: unknown = Reflect.get(target, key, receiver);
		return typeof value === 'function' ? value.bind(target) : value;
	} });
	const verifier = createSoundscaperAudioTrackFreezePlaybackService(createSoundscaperPlaybackProjectService(), watched);
	context.after(() => verifier.dispose());
	const prepare = verifier.prepareProjectForPlayback;
	assert.ok(prepare);
	const older = Promise.resolve(prepare(current));
	try {
		assert.equal(await Promise.race([entered.promise.then(() => true), older.then(() => false)]), true);
		const replacement = applySoundscaperProjectCommand(current, { type: 'project/rename', title: 'Reopened recording' });
		assert.equal(await prepare(replacement), true);
		assert.deepEqual(verifier.projectForPlayback(replacement).requiredAudioSourceIds, [render.id]);
		const newerRenderReads = renderReads;
		assert.ok(newerRenderReads > 0);
		release.resolve();
		assert.equal(await older, false);
		assert.equal(renderReads - newerRenderReads, 0, 'only the current verification may request the render');
		assert.deepEqual(verifier.projectForPlayback(replacement).requiredAudioSourceIds, [render.id]);
	} finally { release.resolve(); await Promise.allSettled([older]); }
});

void test('frozen playback and both deliveries normalize unchanged mixer routes once', async context => {
	const { current, playback } = await freezeFixture(context, []);
	const assignments = current.mixer.edges.filter(edge => edge.kind === 'assignment');
	assert.ok(assignments.length > 0);
	const freeze = Object.freeze;
	let normalizedAssignments = 0;
	const observedFreeze = context.mock.method(Object, 'freeze', (value: unknown) => {
		if (value && typeof value === 'object' && 'kind' in value && value.kind === 'assignment'
			&& new Error().stack?.includes('at projectVerifiedFreezes')) normalizedAssignments += 1;
		return freeze(value);
	});
	try {
		for (const project of [playback.projectForPlayback(current), playback.projectForAudioRenderedFallbackDelivery(current),
			playback.projectForVideoRenderedFallbackDelivery(current)]) {
			assert.deepEqual(project.requiredAudioSourceIds, ['retained-source']);
			assert.deepEqual(project.project.mixer, current.mixer);
			assert.ok(Object.isFrozen(project.project.mixer.edges));
		}
	} finally { observedFreeze.mock.restore(); }
	assert.equal(normalizedAssignments, assignments.length * 3);
});

void test('Freeze projections remove only sidechains and their lanes whose target rack was replaced', async context => {
	const sidechains: MixerEdgeV21[] = ['voice', 'guide'].map(trackId => ({
		id: `${trackId}-key`, kind: 'sidechain', source: { kind: 'track', id: trackId === 'voice' ? 'guide' : 'voice' },
		destination: { kind: 'effect-sidechain', strip: { kind: 'track', id: trackId }, effectId: `${trackId}-limiter` },
		position: 'pre-fader', level: 1, enabled: false, channelMap: [],
	}));
	const { current, playback } = await freezeFixture(context, sidechains);
	for (const { project, requiredAudioSourceIds } of [playback.projectForPlayback(current),
		playback.projectForAudioRenderedFallbackDelivery(current), playback.projectForVideoRenderedFallbackDelivery(current)]) {
		assert.deepEqual(requiredAudioSourceIds, ['retained-source']);
		assert.deepEqual(project.mixer.edges, current.mixer.edges.filter(edge => edge.id !== 'voice-key'));
		assert.deepEqual(project.automationLanes, current.automationLanes.filter(lane => lane.id === 'guide-key-level'));
		assert.ok(Object.isFrozen(project.mixer.edges));
	}
	assert.deepEqual(current.mixer.edges.filter(edge => edge.kind === 'sidechain'), sidechains);
	assert.deepEqual(current.automationLanes.map(lane => lane.id), ['voice-key-level', 'guide-key-level']);
});

void test('playback and both deliveries find admitted Freezes without copying all tracks', async context => {
	const extraTracks = createFixtureArray(64, (position) => createAudioTrack({ id: `session-guide-${String(position)}` }));
	const { current, playback } = await freezeFixture(context, [], extraTracks);
	const map = Array.prototype.map;
	let inspectedTracks = 0;
	Array.prototype.map = new Proxy(map, {
		apply(target, receiver: unknown, args: unknown[]) {
			if (receiver === current.tracks && new Error().stack?.includes('at selectFreshAdmissions')) inspectedTracks += current.tracks.length;
			return Reflect.apply(target, receiver, args) as unknown;
		},
	});
	try {
		for (const { project, requiredAudioSourceIds } of [playback.projectForPlayback(current),
			playback.projectForAudioRenderedFallbackDelivery(current), playback.projectForVideoRenderedFallbackDelivery(current)]) {
			assert.deepEqual(requiredAudioSourceIds, ['retained-source']);
			assert.equal(project.clips.find(clip => clip.sourceId === 'retained-source')?.durationFrames, 48);
			assert.deepEqual(project.tracks.slice(1), current.tracks.slice(1));
		}
	} finally { Array.prototype.map = map; }
	assert.equal(inspectedTracks, 0);
});

void test('reopened Playback and delivery skip copying tracks when no Freeze render has been admitted', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, playback, store } = fixture;
	const frames = 128;
	const pcm = [new Float32Array(frames).fill(0.125), new Float32Array(frames).fill(0.375)];
	pcm[0]![0] = -0;
	const source = createAudioSource({ id: 'plain-dialogue', frameCount: frames, channelCount: 2 });
	const clip = createAudioClip({ id: 'plain-selection', sourceId: source.id, durationFrames: frames });
	const tracks = [createAudioTrack({ id: 'unfrozen-voice', clipIds: [clip.id] }),
		...createFixtureArray(64, (position) => createAudioTrack({ id: `unfrozen-guide-${String(position)}` }))];
	const project = createSoundscaperProject({ id: 'plain-playback', sources: [source], clips: [clip], tracks });
	const map = Array.prototype.map;
	let inspectedTracks = 0;
	let verificationTracks = 0;
	Array.prototype.map = new Proxy(map, {
		apply(target, receiver: unknown, args: unknown[]) {
			const first: unknown = Array.isArray(receiver) ? receiver[0] : null;
			if (Array.isArray(receiver) && first && typeof first === 'object' && 'id' in first && first.id === tracks[0]?.id) {
				const stack = new Error().stack ?? '';
				if (stack.includes('at selectFreshAdmissions')) inspectedTracks += receiver.length;
				if (stack.includes('at checkFreezes')) verificationTracks += receiver.length;
			}
			return Reflect.apply(target, receiver, args) as unknown;
		},
	});
	try {
		await fixture.open(project, new Map([[source.id, pcm]]));
		const reopened = clipboardProject(controller.project);
		await controller.actions.transport.playPause();
		assert.equal(controller.engine.getState().state, 'playing');
		assert.equal(playback.getFreezeStatus(reopened, tracks[0]!.id), 'none');
		for (const delivery of [playback.projectForAudioRenderedFallbackDelivery(reopened),
			playback.projectForVideoRenderedFallbackDelivery(reopened)]) {
			assert.deepEqual(delivery.requiredAudioSourceIds, []);
			assert.deepEqual(delivery.project.tracks, project.tracks);
		}
	} finally {
		Array.prototype.map = map;
		await controller.actions.transport.stop();
	}
	assert.deepEqual((await fixture.render(frames)).map(channel => channel[frames - 1]), [0.125, 0.375]);
	assertPcmChannelsEqual(await readCustodyPcm(store, source), pcm, 'the signed-zero source');
	context.diagnostic(`${String(inspectedTracks)} tracks copied to check for admitted freezes`);
	assert.equal(inspectedTracks, 0);
	assert.equal(verificationTracks, 0, 'Freeze verification should collect only actually frozen tracks');
});

void test('reopened Freeze playback and delivery reserve only possible rendered-clip ID collisions', async context => {
	const { controller, store, playback, native, open } = await audioRenderCustody(context);
	const pcm = createFixtureSamples(64, (position) => position === 0 ? -0 : (position % 9 - 4) / 8);
	const source = createAudioSource({ id: 'voice-source', frameCount: pcm.length, channelCount: 1 });
	const voice = createAudioClip({ id: 'voice-clip', sourceId: source.id, durationFrames: pcm.length, timelineStartFrame: 128 });
	const renderId = `${soundscaperAudioTrackFreezeRequirementId('voice')}clip`;
	const makeClip = (id: string, index: number) => createAudioClip({ id, sourceId: source.id,
		durationFrames: pcm.length, timelineStartFrame: 256 + index * pcm.length });
	const guideClips = [makeClip(renderId, 0), ...createFixtureArray(32, (index) => makeClip(`guide-${String(index)}`, index + 1))];
	const binClips = [makeClip(`${renderId}-2`, 0), ...createFixtureArray(32, (index) => makeClip(`bin-${String(index)}`, index + 1))];
	const project = createSoundscaperProject({ id: 'freeze-render-id', sources: [source], clips: [voice, ...guideClips],
		tracks: [createAudioTrack({ id: 'voice', clipIds: [voice.id] }),
			createAudioTrack({ id: 'guide', clipIds: guideClips.map(({ id }) => id) })], projectBin: { clips: binClips } });
	await open(project, new Map([[source.id, [pcm]]]));
	const original = clipboardProject(controller.project);
	const reference = await renderFreezeBody(store, controller, native.createEngine, {
		project: original, trackId: 'voice', sampleRate: 48_000, renderStartFrame: 128, renderFrameCount: pcm.length,
	});
	const freeze = createSoundscaperAudioFreezeActions({ store, playback }, controller, { createRenderEngine: native.createEngine,
		prepareTimePitchCaches: (snapshot, signal) => controller.prepareCommittedTimePitchCaches(snapshot, signal) });
	try { await freeze.actions.freeze('voice'); }
	finally { await freeze.dispose(); }
	const frozen = clipboardProject(controller.project);
	const add = Set.prototype.add;
	const ownPropertyNames = Object.getOwnPropertyNames;
	let unrelatedIds = 0;
	let repeatedFieldInventories = 0;
	const probe = context.mock.method(Set.prototype, 'add', function(this: Set<unknown>, value: unknown) {
		if (typeof value === 'string' && /^(?:guide|bin)-\d+$/u.test(value)
			&& new Error().stack?.includes('at projectVerifiedFreezes')) unrelatedIds += 1;
		return add.call(this, value);
	});
	const enumerate = context.mock.method(Object, 'getOwnPropertyNames', (value: unknown) => {
		if (value && typeof value === 'object' && 'kind' in value && value.kind === 'audio'
			&& new Error().stack?.includes('at indexFreezeClips')) repeatedFieldInventories++;
		return ownPropertyNames(value);
	});
	try {
		for (const { project: projected, requiredAudioSourceIds } of [playback.projectForPlayback(frozen),
			playback.projectForAudioRenderedFallbackDelivery(frozen), playback.projectForVideoRenderedFallbackDelivery(frozen)]) {
			const [required] = requiredAudioSourceIds;
			const derived = frozen.sources.find(({ id }) => id === required);
			assert.ok(derived?.kind === 'audio');
			assertPcmChannelsEqual(await readCustodyPcm(store, derived), reference.body.channels, 'the admitted Freeze body');
			const track = projected.tracks.find(({ id }) => id === 'voice');
			assert.ok(track?.type === 'audio');
			assert.deepEqual(track.clipIds, [`${renderId}-3`]);
			assert.deepEqual(projected.clips.slice(0, -1), original.clips.slice(1));
			assert.deepEqual(projected.projectBin, original.projectBin);
		}
	} finally { enumerate.mock.restore(); probe.mock.restore(); }
	assertPcmChannelsEqual(await readCustodyPcm(store, source), [pcm], 'untouched signed-zero source');
	context.diagnostic(`${String(unrelatedIds)} unrelated clip IDs reserved across three Freeze projections`);
	assert.equal(unrelatedIds, 0);
	assert.equal(repeatedFieldInventories, 0, 'Freeze playback should check each clip field directly');
});

void test('the Freeze clip index still refuses accessor and symbol fields in unrelated clips', () => {
	const selected = createAudioClip({ id: 'selection', sourceId: 'voice', durationFrames: 32 });
	const unrelated = createAudioClip({ id: 'guide', sourceId: 'voice', durationFrames: 32 });
	const track = createAudioTrack({ id: 'voice', clipIds: [selected.id] });
	let reads = 0;
	const accessor = Object.defineProperty({ ...unrelated }, 'gain', { enumerable: true, get() { reads++; return 0; } });
	assert.throws(() => createFreezeTrackClipSelector([selected, accessor])(track), /gain must be an enumerable own data property/u);
	assert.equal(reads, 0);
	const symbol = { ...unrelated, [Symbol('extra')]: true };
	assert.throws(() => createFreezeTrackClipSelector([selected, symbol])(track), /unsupported field/u);
});

async function freezeFixture(context: TestContext, sidechains: readonly MixerEdgeV21[], otherTracks: readonly ReturnType<typeof createAudioTrack>[] = []) {
	const sampleRate = 48_000;
	const source = createAudioSource({ id: 'samples', frameCount: 48, channelCount: 1, sampleRate });
	const clip = createAudioClip({ id: 'clip', sourceId: source.id, durationFrames: 48 });
	const tracks = ['voice', 'guide'].map(id => createAudioTrack({ id, clipIds: id === 'voice' ? [clip.id] : [],
		effects: [createEffect('limiter', { id: `${id}-limiter` })],
	})).concat(otherTracks);
	const store = createSoundscaperEphemeralProjectStore();
	const playback = createSoundscaperAudioTrackFreezePlaybackService(createSoundscaperPlaybackProjectService(), store);
	context.after(async () => { playback.dispose(); await store.close(); });
	const pcm = createFixtureSamples(48, (index) => index === 0 ? -0 : index / 48);
	await store.writeAudioBuffer(source.storageKey, { sampleRate, numberOfChannels: 1, length: 48, getChannelData: () => pcm }, source);
	let current = createSoundscaperProject({ id: 'freeze-mixer-projection', tracks, sources: [source], clips: [clip] });
	if (sidechains.length) current = applySoundscaperProjectCommand(current, {
		type: 'mixer-graph/set', expected: { ...current.mixer }, mixer: { ...current.mixer, edges: [...current.mixer.edges, ...sidechains] },
	});
	for (const edge of sidechains) {
		const id = `${edge.id}-level`;
		current = applySoundscaperProjectCommand(current, {
			type: 'automation-lane/set', laneId: id, expected: null,
			lane: { id, timebase: 'absolute-samples', address: { kind: 'edge', edgeId: edge.id, parameterId: 'level' },
				points: [{ id: 'opening', position: 0, value: 0.5 }], segments: [] },
		});
	}
	const binding = createSoundscaperAudioFreezeActions({ store, playback }, {
		get project() { return current; },
		actions: { edit: { commit(command) { current = applySoundscaperProjectCommand(current, command); return current; } } },
	}, { createId: kind => `retained-${kind}`, createRenderEngine: () => ({
		loadProject() {},
		async renderTrack(_trackId, options) {
			const output = new Float32Array(Number(options?.outputFrames));
			output.set(pcm);
			return { channels: [output] };
		},
		async dispose() {},
	}) });
	try { await binding.actions.freeze('voice'); }
	finally { await binding.dispose(); }
	return { current, playback, source, store };
}
