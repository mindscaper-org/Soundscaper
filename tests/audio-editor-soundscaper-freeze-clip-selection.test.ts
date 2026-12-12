/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { computeAudioTrackFreezeDigestsV1, type AudioTrackFreezeV1 } from '../src/common/editor/audio-track-freeze-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperAudioTrackFreezePlaybackService } from '../src/soundscaper/editor-audio-track-freeze-playback.ts';
import { createSoundscaperPlaybackProjectService } from '../src/soundscaper/editor-project-playback.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';

void test('Freeze projection admits the timeline once and hashes each track in authored clip order', context => {
	const source = createAudioSource({ id: 'selection-original', sampleRate: 48_000, frameCount: 128,
		channelCount: 1, contentSha256: 'a'.repeat(64) });
	const sourceContentIdentities = [{ sourceId: source.id, contentSha256: source.contentSha256 }];
	const entries = Array.from({ length: 12 }, (_, index) => {
		const clips = [128, 0].map((timelineStartFrame, clipIndex) => createAudioClip({
			id: `freeze-${String(index)}-clip-${String(clipIndex)}`, sourceId: source.id, timelineStartFrame, durationFrames: 128,
		}));
		const track = createAudioTrack({ id: `freeze-track-${String(index)}`, clipIds: clips.map(clip => clip.id) });
		const derivedSource = createAudioSource({ id: `selection-render-${String(index)}`, sampleRate: 48_000, frameCount: 256,
			channelCount: 1, contentSha256: 'b'.repeat(64) });
		const digests = computeAudioTrackFreezeDigestsV1({ sampleRate: 48_000, renderStartFrame: 0, renderFrameCount: 256,
			track, clips, sourceContentIdentities, automationLanes: [], tempoMap: null });
		const freeze: AudioTrackFreezeV1 = { ...digests, schemaVersion: 1, derivedSourceId: derivedSource.id,
			renderStartFrame: 0, renderFrameCount: 256, capturePosition: 'post-insert-pre-strip' };
		return { clips, track: createAudioTrack({ ...track, audioFreeze: freeze }), freeze, derivedSource };
	});
	const unrelated = Array.from({ length: 32 }, (_, index) => createAudioClip({ id: `unrelated-${String(index)}`,
		sourceId: source.id, timelineStartFrame: index * 128, durationFrames: 128 }));
	const project = createSoundscaperProject({ id: 'freeze-clip-selection', sources: [source, ...entries.map(entry => entry.derivedSource)],
		clips: [...entries.flatMap(entry => entry.clips), ...unrelated], tracks: [...entries.map(entry => entry.track),
			createAudioTrack({ id: 'unrelated-track', clipIds: unrelated.map(clip => clip.id) })] });
	const store = createSoundscaperEphemeralProjectStore();
	const playback = createSoundscaperAudioTrackFreezePlaybackService(createSoundscaperPlaybackProjectService(), store);
	context.after(async () => { playback.dispose(); await store.close(); });
	let unrelatedReads = 0;
	const observed = { ...project, clips: project.clips.map(clip => clip.id === 'unrelated-31' ? new Proxy(clip, {
		getOwnPropertyDescriptor(target, key) {
			if (key === 'id') unrelatedReads += 1;
			return Reflect.getOwnPropertyDescriptor(target, key);
		},
	}) : clip) };
	assert.deepEqual(playback.projectForPlayback(observed).requiredAudioSourceIds, []);
	const controlReads = unrelatedReads;
	for (const { track, freeze, derivedSource } of entries) {
		playback.admitVerifiedFreeze({ project, trackId: track.id, freeze, derivedSource, sourceContentIdentities });
	}
	unrelatedReads = 0;
	assert.deepEqual(playback.projectForPlayback(observed).requiredAudioSourceIds, entries.map(entry => entry.derivedSource.id));
	assert.ok(unrelatedReads - controlReads <= 4, `rechecked the unrelated clip ID ${String(unrelatedReads - controlReads)} times`);

	const first = entries[0]!.track;
	const reordered = { ...project, tracks: project.tracks.map(track => track.id === first.id
		? { ...track, clipIds: [...first.clipIds].reverse() } : track) };
	assert.equal(playback.getFreezeStatus(reordered, first.id), 'stale');
	const duplicate = { ...project, clips: [...project.clips, unrelated[0]!] };
	assert.equal(playback.getFreezeStatus(duplicate, first.id), 'stale');
});
