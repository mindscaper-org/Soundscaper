/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createEffect } from '../src/common/editor/effects.js';
import { isImmutableDataTree } from '../src/common/editor/immutable-data-tree.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { prepareCurrentSoundscaperTrackDuplicateCarrierV8 } from '../src/soundscaper/editor-session-clipboard.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';

const SAMPLE_RATE = 48_000;
const FRAMES = 96;
const PCM = Float32Array.from({ length: FRAMES }, (_, frame) => frame === 0 ? -0 : (frame % 23 - 11) / 32);

void test('reopened multitrack Duplicate admits the same source document once for all audio carriers', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, store } = fixture;
	const source = createAudioSource({ id: 'group-recording', sampleRate: SAMPLE_RATE, frameCount: FRAMES, channelCount: 1 });
	const rows = Array.from({ length: 16 }, (_, index) => {
		const clip = createAudioClip({ id: `spoken-${String(index)}`, sourceId: source.id, durationFrames: FRAMES });
		const effect = createEffect('highpass', { id: `mic-filter-${String(index)}`, params: { frequency: 800 + index * 100, q: 1 } });
		const track = createAudioTrack({ id: `mic-${String(index)}`, clipIds: [clip.id], effects: [effect] });
		return { clip, track, effect };
	});
	const guides = Array.from({ length: 16 }, (_, trackIndex) => createAudioTrack({
		id: `dry-guide-${trackIndex}`, effectsActive: false,
		effects: Array.from({ length: 4 }, (_, effectIndex) => createEffect('highpass', { id: `dry-guide-effect-${trackIndex}-${effectIndex}` })),
	}));
	const project = createSoundscaperProject({ id: 'duplicate-reopened-multitrack', sampleRate: SAMPLE_RATE,
		sources: [source], clips: rows.map(({ clip }) => clip), tracks: [...rows.map(({ track }) => track), ...guides],
		automationLanes: rows.map(({ track, effect }, index) => ({ id: `cutoff-${String(index)}`, timebase: 'absolute-samples',
			address: { kind: 'effect', strip: { kind: 'track', id: track.id }, effectId: effect.id, parameterId: 'frequency' },
			points: [{ id: `punch-${String(index)}`, position: 0, value: 800 + index * 100 }], segments: [],
		})),
	});
	await fixture.open(project, new Map([[source.id, [PCM]]]));
	const ids = rows.map(({ track }) => track.id);
	controller.actions.timeline.setExactSelection(12, 72, { trackIds: ids });
	const before = clipboardProject(controller.project);
	const descriptor = Object.getOwnPropertyDescriptor;
	const entered = new Set<object>();
	let trackInventory: unknown;
	let trackTraversals = 0;
	let validations = 0;
	let unrelatedRackChecks = 0;
	const iterate = Array.prototype[Symbol.iterator];
	const has = Set.prototype.has;
	const membership = context.mock.method(Set.prototype, 'has', function (this: Set<unknown>, value: unknown) {
		if (typeof value === 'string' && value.startsWith('dry-guide-effect-')
			&& new Error().stack?.includes('at prepareValidatedTrackDuplicateCarrier')) unrelatedRackChecks += 1;
		return has.call(this, value);
	});
	const measure = context.mock.method(Object, 'getOwnPropertyDescriptor', (value: object, key: PropertyKey) => {
		if (key === 'schemaVersion' && descriptor(value, 'id')?.value === project.id
			&& /at readProjectSchemaIdentity[^\n]*\n\s+at validateSoundscaperProject[^\n]*\n\s+at validateSoundscaperClipboardAuthority/u.test(new Error().stack ?? '')) {
			entered.add(value);
			trackInventory = descriptor(value, 'tracks')?.value as unknown;
			validations++;
		}
		return descriptor(value, key);
	});
	Array.prototype[Symbol.iterator] = function (this: unknown[]): ArrayIterator<unknown> {
		if (this === trackInventory && new Error().stack?.includes('at prepareValidatedTrackDuplicateCarrier')) trackTraversals++;
		return iterate.call(this) as ArrayIterator<unknown>;
	};
	try { controller.actions.edit.duplicate(); }
	finally { Array.prototype[Symbol.iterator] = iterate; measure.mock.restore(); membership.mock.restore(); }
	assert.equal(entered.size, 1);
	assert.ok(isImmutableDataTree([...entered][0]!));
	const after = clipboardProject(controller.project);
	assert.equal(after.tracks.length, rows.length * 2 + guides.length);
	assert.equal(after.clips.length, rows.length * 2);
	assert.equal(after.automationLanes.length, rows.length * 2);
	const originalIds = new Set(before.tracks.map(({ id }) => id));
	const newTracks = after.tracks.filter(({ id }) => !originalIds.has(id));
	for (const [index, original] of rows.entries()) {
		const retained = after.tracks.find(track => track.id === original.track.id);
		assert.deepEqual(retained, before.tracks.find(track => track.id === original.track.id));
		const duplicate = newTracks[index];
		assert.ok(duplicate?.type === 'audio');
		const [effect] = duplicate.effects;
		assert.ok(effect);
		assert.notEqual(effect.id, original.effect.id);
		assert.deepEqual({ ...effect, id: original.effect.id }, original.effect);
		const copy = after.clips.find(clip => duplicate.clipIds.includes(clip.id));
		assert.ok(copy?.kind === 'audio');
		assert.deepEqual([copy.sourceId, copy.sourceStartFrame, copy.timelineStartFrame, copy.durationFrames], [source.id, 12, 12, 60]);
		const lane = after.automationLanes.find(lane => lane.address.kind === 'effect' && lane.address.effectId === effect.id);
		assert.ok(lane);
		assert.deepEqual(lane.address, { kind: 'effect', effectId: effect.id,
			strip: { kind: 'track', id: duplicate.id }, parameterId: 'frequency' });
		assert.deepEqual(lane.points.map(point => point.value), [800 + index * 100]);
	}
	for (const { id } of guides) {
		assert.deepEqual(after.tracks.find(track => track.id === id), before.tracks.find(track => track.id === id));
	}
	assertPcmChannelsEqual(await readCustodyPcm(store, source), [PCM], 'shared source PCM');
	controller.actions.edit.undo();
	assert.deepEqual(clipboardProject(controller.project).tracks, before.tracks);
	assert.deepEqual(clipboardProject(controller.project).automationLanes, before.automationLanes);
	controller.actions.edit.redo();
	assert.deepEqual(clipboardProject(controller.project).clips, after.clips);
	assert.deepEqual(clipboardProject(controller.project).automationLanes, after.automationLanes);
	assert.equal(validations, 1);
	context.diagnostic(`${unrelatedRackChecks} unrelated rack effect collision lookups during sixteen selected duplicates`);
	assert.equal(unrelatedRackChecks, guides.length * 4);
	context.diagnostic(`${trackTraversals} track inventory scans during sixteen selected duplicates`);
	assert.equal(trackTraversals, 3, 'one initial lookup and one shared index each for track and effect IDs');
	assert.throws(() => prepareCurrentSoundscaperTrackDuplicateCarrierV8([...entered][0], {
		sourceTrackId: rows[0]!.track.id, targetTrackId: guides.at(-1)!.id,
		effectIds: [{ sourceId: rows[0]!.effect.id, targetId: 'fresh-effect' }],
	}), /fresh target track identity/u);
});

void test('repeated Duplicate preparation rechecks effect IDs on a shallow frozen project', () => {
	const audio = createAudioTrack({ id: 'voice', effects: [createEffect('highpass', { id: 'voice-filter' })] });
	const guide = createAudioTrack({ id: 'guide', effects: [createEffect('highpass', { id: 'guide-filter' })] });
	const current = Object.freeze(structuredClone(createSoundscaperProject({ tracks: [audio, guide] })));
	const request = { sourceTrackId: audio.id, targetTrackId: 'voice-copy',
		effectIds: [{ sourceId: 'voice-filter', targetId: 'copied-voice-filter' }] };
	for (let run = 0; run < 2; run += 1) {
		assert.deepEqual(prepareCurrentSoundscaperTrackDuplicateCarrierV8(current, request), {
			sourceTrackId: audio.id, effectIds: request.effectIds,
		});
	}
	const guideTrack = current.tracks[1];
	assert.ok(guideTrack?.type === 'audio' && guideTrack.effects[0]);
	assert.ok(Reflect.set(guideTrack.effects[0], 'id', 'copied-voice-filter'));
	assert.throws(() => prepareCurrentSoundscaperTrackDuplicateCarrierV8(current, request), /target effect identity is already in use/u);
});

void test('Duplicate revalidates a frozen carrier input with a mutable nested tempo record', () => {
	const project = createSoundscaperProject({ tracks: [createAudioTrack({ id: 'voice' })] });
	const frozenRoot = Object.freeze(structuredClone(project));
	const request = { sourceTrackId: 'voice', targetTrackId: 'voice-copy', effectIds: [] };
	assert.deepEqual(prepareCurrentSoundscaperTrackDuplicateCarrierV8(frozenRoot, request), { sourceTrackId: 'voice', effectIds: [] });
	const openingTempo = frozenRoot.tempoMap.events[0]!.bpm as { num: number };
	openingTempo.num = 0;
	assert.throws(() => prepareCurrentSoundscaperTrackDuplicateCarrierV8(frozenRoot, request), /bpm|tempo/iu);
});
