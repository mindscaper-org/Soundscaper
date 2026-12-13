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
	const project = createSoundscaperProject({ id: 'duplicate-reopened-multitrack', sampleRate: SAMPLE_RATE,
		sources: [source], clips: rows.map(({ clip }) => clip), tracks: rows.map(({ track }) => track),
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
	let validations = 0;
	const measure = context.mock.method(Object, 'getOwnPropertyDescriptor', (value: object, key: PropertyKey) => {
		if (key === 'schemaVersion' && descriptor(value, 'id')?.value === project.id
			&& /at readProjectSchemaIdentity[^\n]*\n\s+at validateSoundscaperProject[^\n]*\n\s+at validateSoundscaperClipboardAuthority/u.test(new Error().stack ?? '')) {
			entered.add(value);
			validations++;
		}
		return descriptor(value, key);
	});
	try { controller.actions.edit.duplicate(); } finally { measure.mock.restore(); }
	assert.equal(entered.size, 1);
	assert.ok(isImmutableDataTree([...entered][0]!));
	const after = clipboardProject(controller.project);
	assert.equal(after.tracks.length, rows.length * 2);
	assert.equal(after.clips.length, rows.length * 2);
	assert.equal(after.automationLanes.length, rows.length * 2);
	for (const [index, original] of rows.entries()) {
		const retained = after.tracks.find(track => track.id === original.track.id);
		assert.deepEqual(retained, before.tracks.find(track => track.id === original.track.id));
		const duplicate = after.tracks.filter(track => !ids.includes(track.id))[index];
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
	assertPcmChannelsEqual(await readCustodyPcm(store, source), [PCM], 'shared source PCM');
	controller.actions.edit.undo();
	assert.deepEqual(clipboardProject(controller.project).tracks, before.tracks);
	assert.deepEqual(clipboardProject(controller.project).automationLanes, before.automationLanes);
	controller.actions.edit.redo();
	assert.deepEqual(clipboardProject(controller.project).clips, after.clips);
	assert.deepEqual(clipboardProject(controller.project).automationLanes, after.automationLanes);
	assert.equal(validations, 1);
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
