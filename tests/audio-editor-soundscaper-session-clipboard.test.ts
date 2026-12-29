/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { createEffect } from '../src/common/editor/effects.js';
import { createAudioClip, createAudioSource, createAudioTrack, createLabelTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProjectRuntimeSelection } from '../src/soundscaper/editor-project-runtime-selection.ts';
import { createSoundscaperProject, type SoundscaperProject } from '../src/soundscaper/editor-project.ts';
import {
	createSoundscaperTrackDuplicateClipboardV8,
	normalizeSoundscaperTrackDuplicateClipboardV8,
	prepareCurrentSoundscaperTrackDuplicateCarrierV8,
	prepareSoundscaperTrackDuplicateCarrierV8,
} from '../src/soundscaper/editor-session-clipboard.ts';
import { createMemoryFfmpeg } from './helpers/audio-editor-controller-fixtures.js';
import { COPY, createAudioEditorController, createMemoryEngine, createProjectStore } from './helpers/audio-editor-controller-harness.js';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject as currentProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

void test('Duplicate Track keeps a saved effect identity when it contains significant spaces', async context => {
	type Options = NonNullable<Parameters<typeof createAudioEditorController>[1]>;
	const projectRuntime = createSoundscaperProjectRuntimeSelection();
	const controller = createAudioEditorController(null, { headless: true, locale: 'en', copy: COPY,
		projectRuntime, sessionController: projectRuntime.createSessionController(),
		store: createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: 'duplicate-spaced-effect' }),
		engine: createMemoryEngine() as unknown as Options['engine'], ffmpeg: createMemoryFfmpeg() as unknown as Options['ffmpeg'],
	});
	context.after(async () => { await controller.dispose(); });
	await controller.ready;
	await controller.actions.generators.generate('tone', { amplitude: .25, channelCount: 1, durationSeconds: .01, frequency: 440 });
	const trackId = controller.getSnapshot().selectedTrackId!;
	const effectId = ' highpass from original ';
	controller.actions.edit.commit({ type: 'effect/add', scope: 'track', trackId, effect: createEffect('highpass', { id: effectId }) });
	controller.actions.edit.commit({ type: 'automation-lane/set', laneId: 'original-curve', expected: null, lane: {
		id: 'original-curve', timebase: 'absolute-samples',
		address: { kind: 'effect', strip: { kind: 'track', id: trackId }, effectId, parameterId: 'frequency' },
		points: [{ id: 'curve-start', position: 0, value: 120 }], segments: [],
	} });
	const before = controller.getSnapshot().project as unknown as SoundscaperProject;
	const originalTrack = before.tracks.find(track => track.id === trackId);
	assert.ok(originalTrack?.type === 'audio');
	assert.equal(originalTrack.effects[0]?.id, effectId);
	controller.actions.track.duplicate(trackId);
	const after = controller.getSnapshot().project as unknown as SoundscaperProject;
	const copied = after.tracks.find(track => track.id === controller.getSnapshot().selectedTrackId);
	assert.ok(copied?.type === 'audio' && copied.id !== trackId);
	const copyEffectId = copied.effects[0]?.id;
	assert.ok(copyEffectId && copyEffectId !== effectId);
	assert.deepEqual(after.tracks.find(track => track.id === trackId), originalTrack);
	const copiedCurve = after.automationLanes.find(lane => lane.id !== 'original-curve');
	assert.deepEqual(copiedCurve?.address, { kind: 'effect', strip: { kind: 'track', id: copied.id }, effectId: copyEffectId, parameterId: 'frequency' });
	assert.deepEqual(copiedCurve?.points.map(({ position, value }) => [position, value]), [[0, 120]]);
	controller.actions.edit.undo();
	assert.deepEqual(controller.getSnapshot().project?.tracks, before.tracks);
});

void test('track duplicate carrier keeps an exact stored project and source effect identity', () => {
	const project = createSoundscaperProject({ id: ' clip origin ', tracks: [createAudioTrack({ id: 'voice',
		effects: [createEffect('highpass', { id: ' source effect ' })],
	})] });
	const captured = createSoundscaperTrackDuplicateClipboardV8(project, 'voice');
	assert.equal(captured.originProjectId, project.id);
	assert.deepEqual(captured.effectIds, [' source effect ']);
	const request = { sourceTrackId: 'voice', targetTrackId: 'voice-copy', effectIds: [{ sourceId: ' source effect ', targetId: 'copy-effect' }] };
	assert.deepEqual(prepareSoundscaperTrackDuplicateCarrierV8(project, structuredClone(captured), request), {
		sourceTrackId: 'voice', effectIds: request.effectIds,
	});
	assert.throws(() => prepareSoundscaperTrackDuplicateCarrierV8(project, { ...captured, originProjectId: project.id.trim() }, request), /stale/u);
	assert.throws(() => prepareCurrentSoundscaperTrackDuplicateCarrierV8(project, { ...request,
		effectIds: [{ sourceId: 'source effect', targetId: 'copy-effect' }],
	}), /source effects changed/u);
});

for (const extraTrack of [
	createLabelTrack({ id: 'labels', name: 'Labels' }),
	{ id: 'video', name: 'Video', type: 'video', clipIds: [], locked: false },
]) {
	test(`track duplication ignores a ${extraTrack.type} track without an effect rack`, () => {
		const voice = createAudioTrack({
			id: 'voice', name: 'Voice', clipIds: [],
			effects: [createEffect('highpass', { id: 'voice-gain' })],
		});
		const project = createSoundscaperProject({
			tracks: [voice, extraTrack],
			sequences: [{
				id: 'main-sequence', rate: { num: 30, den: 1 },
				trackIds: ['voice', String(extraTrack.id)],
			}],
			primarySequenceId: 'main-sequence',
		} as never);

		const carrier = prepareCurrentSoundscaperTrackDuplicateCarrierV8(project, {
			sourceTrackId: 'voice', targetTrackId: 'voice-copy',
			effectIds: [{ sourceId: 'voice-gain', targetId: 'voice-copy-gain' }],
		});
		assert.deepEqual(carrier.effectIds, [
			{ sourceId: 'voice-gain', targetId: 'voice-copy-gain' },
		]);
		assert.equal(Object.isFrozen(carrier), true);
	});
}

test('track duplicate clipboard captures and normalizes detached immutable authority', () => {
	const project = clipboardProject();
	const captured = createSoundscaperTrackDuplicateClipboardV8(project, 'voice');
	const normalized = normalizeSoundscaperTrackDuplicateClipboardV8(structuredClone(captured));

	assert.deepEqual(normalized, captured);
	assert.notStrictEqual(normalized, captured);
	assert.equal(Object.isFrozen(captured), true);
	assert.equal(Object.isFrozen(captured.effectIds), true);
	assert.equal(Object.isFrozen(normalized), true);
	assert.equal(Object.isFrozen(normalized.effectIds), true);
});


test('track duplicate clipboard requires a fresh target track identity', () => {
	const project = clipboardProject();
	const captured = createSoundscaperTrackDuplicateClipboardV8(project, 'voice');
	for (const targetTrackId of ['voice', 'music']) {
		assert.throws(
			() => prepareSoundscaperTrackDuplicateCarrierV8(project, captured, {
				...duplicateRequest(), targetTrackId,
			}),
			/fresh target track identity/iu,
		);
	}
});

test('preparing a live track duplicate validates the project once', () => {
	const project = clipboardProject();
	let projectInventories = 0;
	const counted = new Proxy(project, {
		ownKeys(target) {
			projectInventories += 1;
			return Reflect.ownKeys(target);
		},
	});
	createSoundscaperTrackDuplicateClipboardV8(counted, 'voice');
	const inventoriesPerValidation = projectInventories;
	assert.ok(inventoriesPerValidation > 0);
	projectInventories = 0;
	assert.deepEqual(prepareCurrentSoundscaperTrackDuplicateCarrierV8(counted, duplicateRequest()), {
		sourceTrackId: 'voice', effectIds: duplicateRequest().effectIds,
	});
	assert.equal(projectInventories, inventoriesPerValidation);
});

void test('track duplication checks the source owner and fresh target during one track traversal', () => {
	const tracks = createFixtureArray(96, (index) => createAudioTrack({ id: `ordered-${index}` }));
	const project = createSoundscaperProject({ tracks });
	const request = { sourceTrackId: tracks.at(-1)!.id, targetTrackId: 'new-track', effectIds: [] };
	const clipboard = createSoundscaperTrackDuplicateClipboardV8(project, request.sourceTrackId);
	let trackVisits = 0;
	const counted = { ...project, tracks: project.tracks.map(track => new Proxy(track, {
		get(target, property, receiver): unknown {
			if (property === 'id' && new Error().stack?.includes('at prepareValidatedTrackDuplicateCarrier')) ++trackVisits;
			return Reflect.get(target, property, receiver);
		},
	})) };
	const expected = { sourceTrackId: request.sourceTrackId, effectIds: [] };
	assert.deepEqual(prepareCurrentSoundscaperTrackDuplicateCarrierV8(counted, request), expected);
	assert.deepEqual(prepareSoundscaperTrackDuplicateCarrierV8(counted, clipboard, request), expected);
	assert.equal(trackVisits, 2 * tracks.length);
	assert.throws(() => prepareCurrentSoundscaperTrackDuplicateCarrierV8(counted, { ...request, targetTrackId: tracks[0]!.id }),
		/fresh target track identity/u);
	assert.throws(() => prepareCurrentSoundscaperTrackDuplicateCarrierV8(counted, { ...request, sourceTrackId: 'unknown-track' }),
		/source track is unavailable/u);
});

void test('duplicating an audio rack checks its allocated effect IDs without collecting all guide rack IDs', context => {
	const guides = Array.from({ length: 24 }, (_, trackIndex) => createAudioTrack({ id: `guide-${trackIndex}`,
		effects: createFixtureArray(12, (effectIndex) => createEffect('highpass', { id: `guide-effect-${trackIndex}-${effectIndex}` })),
	}));
	const voice = createAudioTrack({ id: 'voice', effects: [createEffect('highpass', { id: 'voice-filter' })] });
	const project = createSoundscaperProject({ tracks: [...guides, voice] });
	const request = { sourceTrackId: voice.id, targetTrackId: 'voice-copy',
		effectIds: [{ sourceId: 'voice-filter', targetId: 'copied-voice-filter' }] };
	const add = Set.prototype.add;
	let guideEffectInsertions = 0;
	context.mock.method(Set.prototype, 'add', function (this: Set<unknown>, value: unknown) {
		if (typeof value === 'string' && value.startsWith('guide-effect-')) guideEffectInsertions += 1;
		return add.call(this, value);
	});
	createSoundscaperTrackDuplicateClipboardV8(project, voice.id);
	const validationInsertions = guideEffectInsertions;
	guideEffectInsertions = 0;
	assert.deepEqual(prepareCurrentSoundscaperTrackDuplicateCarrierV8(project, request), {
		sourceTrackId: voice.id, effectIds: request.effectIds,
	});
	assert.equal(guideEffectInsertions, validationInsertions);
	assert.throws(() => prepareCurrentSoundscaperTrackDuplicateCarrierV8(project, {
		...request, effectIds: [{ sourceId: 'voice-filter', targetId: 'guide-effect-23-11' }],
	}), /target effect identity is already in use/iu);
});

void test('Duplicate Track uses already validated effect IDs from unrelated reopened racks', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, render, store } = fixture;
	const selectedPcm = createFixtureSamples(64, (frame) => frame === 0 ? -0 : 0.25);
	const guidePcm = createFixtureSamples(64, (frame) => frame === 0 ? -0 : -0.5);
	const source = createAudioSource({ id: 'speech', sampleRate: 48_000, frameCount: selectedPcm.length, channelCount: 1 });
	const guide = createAudioSource({ id: 'guide', sampleRate: 48_000, frameCount: guidePcm.length, channelCount: 1 });
	const clip = createAudioClip({ id: 'speech-clip', sourceId: source.id, durationFrames: selectedPcm.length });
	const guideClip = createAudioClip({ id: 'guide-clip', sourceId: guide.id, timelineStartFrame: 64, durationFrames: guidePcm.length });
	const track = createAudioTrack({ id: 'voice', name: 'Speech', clipIds: [clip.id], effectsActive: false,
		effects: [createEffect('highpass', { id: 'speech-filter' })] });
	const guides = Array.from({ length: 24 }, (_, index) => createAudioTrack({
		id: `custody-guide-${String(index)}`, clipIds: index === 0 ? [guideClip.id] : [], effectsActive: false,
		effects: createFixtureArray(12, (fx) => createEffect('highpass', { id: `custody-gfx-${String(index)}-${String(fx)}` })),
	}));
	const project = createSoundscaperProject({ id: 'duplicate-admitted-racks',
		sources: [source, guide], clips: [clip, guideClip], tracks: [track, ...guides],
	});
	await fixture.open(project, new Map([[source.id, [selectedPcm]], [guide.id, [guidePcm]]]));
	await controller.actions.preferences.update({ editing: { applyMicrofadesToNewClips: false } });
	const before = currentProject(controller.project);
	const original = await render(128);
	const getDescriptor = Object.getOwnPropertyDescriptor;
	let inspectedGuideSlots = 0;
	const observer = context.mock.method(Object, 'getOwnPropertyDescriptor', (value: object, key: PropertyKey) => {
		const first: unknown = Array.isArray(value) ? value[0] : null;
		if (first && typeof first === 'object' && 'id' in first && typeof first.id === 'string' && first.id.startsWith('custody-gfx-')
			&& new Error().stack?.includes('at trackEffectIds')) inspectedGuideSlots += 1;
		return getDescriptor(value, key);
	});
	try { controller.actions.track.duplicate(track.id); }
	finally { observer.mock.restore(); }
	const after = currentProject(controller.project);
	const copied = after.tracks.find(({ id }) => id === controller.getSnapshot().selectedTrackId);
	assert.ok(copied?.type === 'audio' && copied.id !== track.id && copied.effects[0]?.id !== track.effects[0]?.id);
	assert.equal(after.clips.find(({ id }) => id === copied.clipIds[0])?.sourceId, source.id);
	assert.deepEqual(after.tracks.filter(({ id }) => id.startsWith('custody-guide-')), before.tracks.slice(1));
	const mixed = await render(128);
	assert.deepEqual(mixed.map(channel => channel.slice(0, 64)), original.map(channel => channel.slice(0, 64).map(value => value * 2)));
	assert.deepEqual(mixed.map(channel => channel.slice(64)), original.map(channel => channel.slice(64)));
	assertPcmChannelsEqual(await readCustodyPcm(store, guide), [guidePcm], 'unchanged guide PCM');
	controller.actions.edit.undo();
	assert.deepEqual(currentProject(controller.project).tracks, before.tracks);
	assert.deepEqual(await render(128), original);
	assert.throws(() => prepareCurrentSoundscaperTrackDuplicateCarrierV8(before, {
		sourceTrackId: track.id, targetTrackId: 'fresh-voice',
		effectIds: [{ sourceId: 'speech-filter', targetId: 'custody-gfx-23-11' }],
	}), /target effect identity is already in use/u);
	assert.equal(inspectedGuideSlots, 0, 'admitted guide racks need no second structural inspection');
});

test('track duplicate clipboard requires one-to-one effect remapping', () => {
	const project = clipboardProject();
	for (const effectIds of [
		[
			{ sourceId: 'voice-highpass', targetId: 'copy-effect' },
			{ sourceId: 'voice-limiter', targetId: 'copy-effect' },
		],
	]) {
		assert.throws(
			() => prepareCurrentSoundscaperTrackDuplicateCarrierV8(project, {
				...duplicateRequest(), effectIds,
			}),
			/must be one-to-one/iu,
		);
	}
});

test('track duplicate clipboard refuses target effect identities already in the project', () => {
	const project = clipboardProject();
	const captured = createSoundscaperTrackDuplicateClipboardV8(project, 'voice');
	assert.throws(
		() => prepareSoundscaperTrackDuplicateCarrierV8(project, captured, {
			...duplicateRequest(),
			effectIds: [
				{ sourceId: 'voice-highpass', targetId: 'music-highpass' },
				{ sourceId: 'voice-limiter', targetId: 'copy-limiter' },
			],
		}),
		/already in use/iu,
	);
});

function clipboardProject(): SoundscaperProject {
	return createSoundscaperProject({
		id: 'clipboard-project', title: 'Clipboard project', revision: 3,
		now: '2026-09-30T12:00:00.000Z',
		tracks: [
			createAudioTrack({
				id: 'voice', name: 'Voice', clipIds: [],
				effects: [
					createEffect('highpass', { id: 'voice-highpass' }),
					createEffect('limiter', { id: 'voice-limiter' }),
				],
			}),
			createAudioTrack({
				id: 'music', name: 'Music', clipIds: [],
				effects: [createEffect('highpass', { id: 'music-highpass' })],
			}),
		],
		sequences: [{
			id: 'main-sequence', rate: { num: 30, den: 1 }, trackIds: ['voice', 'music'],
		}],
		primarySequenceId: 'main-sequence',
	} as never);
}

function duplicateRequest() {
	return {
		sourceTrackId: 'voice', targetTrackId: 'voice-copy',
		effectIds: [
			{ sourceId: 'voice-highpass', targetId: 'copy-highpass' },
			{ sourceId: 'voice-limiter', targetId: 'copy-limiter' },
		],
	};
}
