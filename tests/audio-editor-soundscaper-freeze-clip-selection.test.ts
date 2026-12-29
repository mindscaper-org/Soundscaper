/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { computeAudioTrackFreezeDigestsV1, type AudioTrackFreezeV1 } from '../src/common/editor/audio-track-freeze-v21.ts';
import { createEffect } from '../src/common/editor/effects.js';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperAudioTrackFreezePlaybackService } from '../src/soundscaper/editor-audio-track-freeze-playback.ts';
import { createSoundscaperPlaybackProjectService } from '../src/soundscaper/editor-project-playback.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import {
	reconcileSoundscaperProjectFeatureRequirements, soundscaperAudioTrackFreezeRequirementId, validateSoundscaperProjectFeatureRequirements,
} from '../src/soundscaper/editor-project-feature-requirements.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

void test('Freeze projection checks clips and automation once per operation', context => {
	const source = createAudioSource({ id: 'selection-original', sampleRate: 48_000, frameCount: 128,
		channelCount: 1, contentSha256: 'a'.repeat(64) });
	const sourceContentIdentities = [{ sourceId: source.id, contentSha256: source.contentSha256 }];
	const rackLane = { id: 'frozen-rack-lane', timebase: 'absolute-samples', points: [{ id: 'rack-point', position: 0, value: 1_000 }], segments: [],
		address: { kind: 'effect', strip: { kind: 'track', id: 'freeze-track-0' }, effectId: 'freeze-filter', parameterId: 'frequency' } } as const;
	const unrelatedLane = { id: 'unrelated-lane', timebase: 'absolute-samples', points: [{ id: 'outside-point', position: 0, value: 1 }], segments: [],
		address: { kind: 'strip', strip: { kind: 'track', id: 'unrelated-track' }, parameterId: 'gain' } } as const;
	const entries = createFixtureArray(12, (index) => {
		const clips = [128, 0].map((timelineStartFrame, clipIndex) => createAudioClip({
			id: `freeze-${String(index)}-clip-${String(clipIndex)}`, sourceId: source.id, timelineStartFrame, durationFrames: 128,
		}));
		const track = createAudioTrack({ id: `freeze-track-${String(index)}`, clipIds: clips.map(clip => clip.id),
			effects: [
				{ id: index === 0 ? 'freeze-filter' : `freeze-filter-${String(index)}`, type: 'highpass', enabled: true,
					params: { frequency: 1_000, q: 1 } },
				...(index === 0 ? [createEffect('gate', { id: 'freeze-gate' })] : []),
			] });
		const derivedSource = createAudioSource({ id: `selection-render-${String(index)}`, sampleRate: 48_000, frameCount: 256,
			channelCount: 1, contentSha256: 'b'.repeat(64) });
		const digests = computeAudioTrackFreezeDigestsV1({ sampleRate: 48_000, renderStartFrame: 0, renderFrameCount: 256,
			track, clips, sourceContentIdentities, automationLanes: index === 0 ? [rackLane] : [], tempoMap: null });
		const freeze: AudioTrackFreezeV1 = { ...digests, schemaVersion: 1, derivedSourceId: derivedSource.id,
			renderStartFrame: 0, renderFrameCount: 256, capturePosition: 'post-insert-pre-strip' };
		return { clips, track: createAudioTrack({ ...track, audioFreeze: freeze }), freeze, derivedSource };
	});
	const unrelated = createFixtureArray(32, (index) => createAudioClip({ id: `unrelated-${String(index)}`,
		sourceId: source.id, timelineStartFrame: index * 128, durationFrames: 128 }));
	const project = createSoundscaperProject({ id: 'freeze-clip-selection', sources: [source, ...entries.map(entry => entry.derivedSource)],
		automationLanes: [rackLane, unrelatedLane],
		clips: [...entries.flatMap(entry => entry.clips), ...unrelated], tracks: [...entries.map(entry => entry.track),
			createAudioTrack({ id: 'unrelated-track', clipIds: unrelated.map(clip => clip.id) })] });
	const store = createSoundscaperEphemeralProjectStore();
	const base = createSoundscaperPlaybackProjectService();
	const playback = createSoundscaperAudioTrackFreezePlaybackService(base, store);
	context.after(async () => { playback.dispose(); await store.close(); });
	const watchedEdge = project.mixer.edges.find(edge => edge.source.kind === 'track' && edge.source.id === 'unrelated-track');
	assert.ok(watchedEdge);
	let assignmentReads = 0;
	let unrelatedClipReads = 0;
	let unrelatedEffectsReads = 0;
	let unrelatedLaneReads = 0;
	let sourceReads = 0;
	const observed = { ...project,
		sources: project.sources.map(entry => entry.id === 'selection-render-11' ? new Proxy(entry, {
			get(target, key, receiver) {
				if (key === 'id') sourceReads += 1;
				return Reflect.get(target, key, receiver);
			},
		}) : entry),
		mixer: { ...project.mixer, edges: project.mixer.edges.map(edge => edge === watchedEdge ? new Proxy(edge, {
			get(target, key, receiver) {
				if (key === 'destination') assignmentReads += 1;
				return Reflect.get(target, key, receiver);
			},
		}) : edge) },
		clips: project.clips.map(clip => clip.id === 'unrelated-31' ? watchId(new Proxy(clip, {
			get(target, key, receiver) {
				if (key === 'effects') unrelatedEffectsReads += 1;
				return Reflect.get(target, key, receiver);
			},
		}), () => { unrelatedClipReads += 1; }) : clip),
		automationLanes: project.automationLanes.map(lane => lane.id === unrelatedLane.id ? watchId(lane, () => { unrelatedLaneReads += 1; }) : lane),
	};
	assert.deepEqual(reconcileSoundscaperProjectFeatureRequirements(observed, observed.featureRequirements),
		project.featureRequirements);
	assert.ok(unrelatedClipReads <= 4, `feature reconciliation reread the unrelated clip ID ${String(unrelatedClipReads)} times`);
	assert.ok(unrelatedLaneReads <= 4,
		`feature reconciliation reread the unrelated automation lane ID ${String(unrelatedLaneReads)} times`);
	const readsPerReconciliation = unrelatedClipReads;
	unrelatedClipReads = 0;
	assert.equal(validateSoundscaperProjectFeatureRequirements(observed), true);
	assert.equal(unrelatedClipReads, readsPerReconciliation,
		'full feature validation should admit the same clip collection once');
	unrelatedClipReads = 0;
	unrelatedLaneReads = 0;
	unrelatedEffectsReads = 0;
	assignmentReads = 0;
	const foreign = entries[0]!;
	playback.admitVerifiedFreeze({ project: { ...project, id: 'foreign-freeze-project' }, trackId: foreign.track.id,
		freeze: foreign.freeze, derivedSource: foreign.derivedSource, sourceContentIdentities });
	sourceReads = 0;
	const unprojected = base.projectForPlayback(observed);
	const baseSourceReads = sourceReads;
	sourceReads = 0;
	unrelatedClipReads = 0;
	unrelatedLaneReads = 0;
	unrelatedEffectsReads = 0;
	assignmentReads = 0;
	const unverified = playback.projectForPlayback(observed);
	const extraSourceReads = sourceReads - baseSourceReads;
	assert.deepEqual(unverified.requiredAudioSourceIds, []);
	assert.deepEqual(unverified, unprojected);
	const controlClipReads = unrelatedClipReads, controlLaneReads = unrelatedLaneReads;
	const controlEffectsReads = unrelatedEffectsReads;
	const controlAssignmentReads = assignmentReads;
	for (const { track, freeze, derivedSource } of entries) {
		playback.admitVerifiedFreeze({ project, trackId: track.id, freeze, derivedSource, sourceContentIdentities });
	}
	unrelatedClipReads = 0;
	unrelatedLaneReads = 0;
	unrelatedEffectsReads = 0;
	assignmentReads = 0;
	assert.deepEqual(playback.projectForPlayback(observed).requiredAudioSourceIds, entries.map(entry => entry.derivedSource.id));
	assert.ok(unrelatedClipReads - controlClipReads <= 4, `rechecked the unrelated clip ID ${String(unrelatedClipReads - controlClipReads)} times`);
	assert.ok(unrelatedLaneReads - controlLaneReads <= 6, `rechecked the unrelated automation lane ID ${String(unrelatedLaneReads - controlLaneReads)} times`);

	assert.ok(unrelatedEffectsReads - controlEffectsReads <= 2,
		`rechecked the unrelated clip rack ${String(unrelatedEffectsReads - controlEffectsReads)} times`);

	assert.ok(assignmentReads - controlAssignmentReads <= 2,
		`rechecked an unrelated assignment ${String(assignmentReads - controlAssignmentReads)} times`);

	assert.equal(extraSourceReads, 0,
		'playback should skip indexing additional sources when no Freeze admission matches');
	const first = entries[0]!.track;
	const projectWithDetector = (enabled: boolean) => createSoundscaperProject({
		...project,
		clips: project.clips.map(clip => clip.id === 'unrelated-31' ? createAudioClip({
			...clip, effects: [createEffect('audacity-auto-duck', {
				id: 'unrelated-duck', enabled, context: { controlTrackId: first.id },
			})],
		}) : clip),
	});
	assert.deepEqual(playback.projectForPlayback(projectWithDetector(true)).requiredAudioSourceIds,
		entries.slice(1).map(entry => entry.derivedSource.id));
	assert.deepEqual(playback.projectForPlayback(projectWithDetector(false)).requiredAudioSourceIds,
		entries.map(entry => entry.derivedSource.id));

	const projectWithMixerSidechain = (enabled: boolean) => createSoundscaperProject({
		...project,
		mixer: { ...project.mixer, edges: [...project.mixer.edges, {
			id: 'external-rack-input', kind: 'sidechain', source: { kind: 'track', id: 'unrelated-track' },
			destination: { kind: 'effect-sidechain', strip: { kind: 'track', id: first.id }, effectId: 'freeze-gate' },
			level: 1, position: 'post-fader', enabled, channelMap: [],
		}] },
	});
	assert.deepEqual(playback.projectForPlayback(projectWithMixerSidechain(true)).requiredAudioSourceIds,
		entries.slice(1).map(entry => entry.derivedSource.id));
	assert.deepEqual(playback.projectForPlayback(projectWithMixerSidechain(false)).requiredAudioSourceIds,
		entries.map(entry => entry.derivedSource.id));

	const reordered = { ...project, tracks: project.tracks.map(track => track.id === first.id
		? { ...track, clipIds: [...first.clipIds].reverse() } : track) };
	assert.equal(playback.getFreezeStatus(reordered, first.id), 'stale');
	assert.throws(() => reconcileSoundscaperProjectFeatureRequirements(reordered, project.featureRequirements),
		/conflicts with project authority/u);
	const emptyManifest = { ...project.featureRequirements, requirements: [] };
	const reorderedManifest = reconcileSoundscaperProjectFeatureRequirements(reordered, emptyManifest);
	assert.equal(reorderedManifest.requirements.find(entry => entry.id === soundscaperAudioTrackFreezeRequirementId(first.id))
		?.disposition, 'bypass');
	const duplicate = { ...project, clips: [...project.clips, unrelated[0]!] };
	assert.equal(playback.getFreezeStatus(duplicate, first.id), 'stale');
	const duplicateManifest = reconcileSoundscaperProjectFeatureRequirements(duplicate, emptyManifest);
	assert.equal(duplicateManifest.requirements.filter(entry => entry.disposition === 'bypass').length, entries.length);
	const changedRack = { ...project, automationLanes: project.automationLanes.map(lane => lane.id === rackLane.id
		? { ...lane, points: [{ id: 'rack-point', position: 0, value: 2_000 }] } : lane) };
	assert.equal(playback.getFreezeStatus(changedRack, first.id), 'stale');
	const malformedLane = { ...project, automationLanes: project.automationLanes.map(lane => lane.id === unrelatedLane.id
		? { ...lane, timebase: 'invalid' } : lane) };
	assert.equal(playback.getFreezeStatus(malformedLane, first.id), 'stale');
	const malformedLaneManifest = reconcileSoundscaperProjectFeatureRequirements(malformedLane, emptyManifest);
	assert.equal(malformedLaneManifest.requirements.filter(entry => entry.disposition === 'bypass').length, entries.length);
});

function watchId<Value extends object>(record: Value, onRead: () => void): Value {
	return new Proxy(record, { getOwnPropertyDescriptor(target, key) {
		if (key === 'id') onRead();
		return Reflect.getOwnPropertyDescriptor(target, key);
	} });
}
