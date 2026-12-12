/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { readTrackPlaylists } from '../src/common/editor/track-playlist-records.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { readSoundscaperRecoveryAvailableMediaSources } from '../src/soundscaper/editor-project-recovery-media.ts';
import { createSoundscaperProjectRecoveryActions } from '../src/soundscaper/editor-project-recovery-service.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';

for (const damage of ['unrelated-track', 'clip-duration', 'beat-sibling', 'conflicting-ids', 'all-durations'] as const) {
	void test(`dormant playlist recovery with ${damage} keeps exactly the supported arrangement`, async context => {
		const store = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await store.close(); });
		const sourceRows = ['wanted', 'other'].map((id, index) => ({
			source: createAudioSource({ id, frameCount: 4, sampleRate: 48_000, channelCount: 1 }),
			pcm: Float32Array.of(0.25 + 0.5 * index, 0.375, 0, 0),
		}));
		const sources = sourceRows.map(({ source }) => source);
		for (const { source, pcm } of sourceRows) {
			const writer = await store.beginSourceWrite(source.storageKey, source);
			await writer.write([pcm]);
			await writer.commit();
		}
		const clips = sources.map((source, index) => createAudioClip({
			id: `${source.id}-clip`, sourceId: source.id, durationFrames: 4, timelineStartFrame: index * 64,
			...(damage === 'beat-sibling' && index === 0 ? {
				anchor: 'musical', musicalExtent: 'beat', musicalStartBeat: { num: 0, den: 1 }, musicalDurationBeats: { num: 1, den: 6_000 },
			} : {}),
		}));
		const track = createAudioTrack({ id: 'voice', clipIds: clips.map(clip => clip.id) });
		const base = createSoundscaperProject({ id: 'recovery-dormant-clip-duration', sources, clips, tracks: [track] });
		const original = applySoundscaperProjectCommand(base, { type: 'track/playlist-create', trackId: track.id,
			mode: 'empty', id: 'working', name: 'Working edit', originalId: 'published', originalName: 'Published edit' });
		await store.saveProject(original);
		const [collection] = readTrackPlaylists(original);
		assert.ok(collection);
		const dormant = collection.playlists.find(playlist => playlist.id === 'published');
		const state = dormant?.state;
		assert.ok(dormant && state && state.clips.length === 2);
		const damagedClips = state.clips.map((clip, index) => {
			if (index === 0 && damage !== 'all-durations') return clip;
			return { ...clip, durationFrames: -1, ...(damage === 'conflicting-ids' ? { id: state.clips[0]?.id } : {}) };
		});
		const damaged = damage === 'unrelated-track'
			? { ...original, tracks: original.tracks.map(track => ({ ...track, gain: -999 })) }
			: { ...original, metadata: { ...original.metadata, trackPlaylists: [{ ...collection,
				playlists: collection.playlists.map(playlist => playlist.id !== dormant.id ? playlist : { ...dormant, state: { ...state, clips: damagedClips } }),
			}] } };
		assert.throws(() => validateSoundscaperProject(damaged));
		store.memory.projects.set(original.id, damaged);
		assert.deepEqual(await readSoundscaperRecoveryAvailableMediaSources(store, damaged), new Set(sources.map(source => source.id)));
		const recovery = createSoundscaperProjectRecoveryActions(store);
		const inspection = await recovery.inspect(original.id);
		assert.equal(inspection.candidates[0]?.status, 'repairable');
		const recovered = await recovery.recover(inspection, 0);
		assert.ok(validateSoundscaperProject(recovered.project));
		const reopened = await store.loadProject(recovered.project.id);
		assert.ok(reopened);
		assert.deepEqual(store.memory.projects.get(original.id), damaged);
		assert.deepEqual(reopened.clips, []);
		const [recoveredCollection] = readTrackPlaylists(reopened);
		assert.equal(recoveredCollection?.activeId, 'working');
		const clipChanges = recovered.changes.filter(change => change.path.includes('.state.clips['));
		if (damage === 'conflicting-ids' || damage === 'all-durations') {
			assert.deepEqual(recoveredCollection.playlists.map(playlist => playlist.id), ['working']);
			assert.deepEqual(reopened.sources, []);
			assert.deepEqual(clipChanges, []);
			return;
		}
		const recalled = applySoundscaperProjectCommand(reopened, { type: 'track/playlist-activate', trackId: track.id, id: dormant.id });
		const durationDamaged = damage === 'clip-duration' || damage === 'beat-sibling';
		const surviving = durationDamaged ? sourceRows.slice(0, 1) : sourceRows;
		assert.deepEqual(recalled.clips, clips.slice(0, surviving.length));
		assert.deepEqual(recalled.sources, surviving.map(({ source }) => source));
		for (const { source, pcm } of surviving) {
			const samples: number[] = [];
			for await (const chunk of store.readSourceChunks(source.storageKey)) samples.push(...chunk.channels[0]!);
			assert.deepEqual(samples, [...pcm]);
		}
		assert.deepEqual(clipChanges.map(({ path, reasonCode }) => [path, reasonCode]), durationDamaged
			? [['metadata.trackPlaylists[0].playlists[0].state.clips[1]', 'data-reset']] : []);
	});
}
