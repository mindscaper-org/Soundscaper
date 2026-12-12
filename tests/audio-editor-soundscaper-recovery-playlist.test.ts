/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { readTrackPlaylists } from '../src/common/editor/track-playlist-records.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { repairSoundscaperProject } from '../src/soundscaper/editor-project-recovery-repair.ts';
import { createSoundscaperProjectRecoveryActions } from '../src/soundscaper/editor-project-recovery-service.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

void test('recovery preserves a dormant playlist with both readable and missing clips', async context => {
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await store.close(); });
	const retained = createAudioSource({ id: 'retained', frameCount: 2, sampleRate: 48_000, channelCount: 1 });
	const missing = createAudioSource({ id: 'missing', frameCount: 2, sampleRate: 48_000, channelCount: 1 });
	const clips = [retained, missing].map((source, index) => createAudioClip({
		id: `${source.id}-clip`, sourceId: source.id, durationFrames: 2, timelineStartFrame: index * 2,
	}));
	const track = createAudioTrack({ id: 'arrangement', clipIds: clips.map(clip => clip.id) });
	const original = createSoundscaperProject({ id: 'partial-playlist', sources: [retained, missing], clips, tracks: [track] });
	const project = applySoundscaperProjectCommand(original, { type: 'track/playlist-create', trackId: track.id,
		mode: 'empty', id: 'current', name: 'Current edit', originalId: 'original', originalName: 'Original edit' });
	const writer = await store.beginSourceWrite(retained.storageKey, retained);
	await writer.write([Float32Array.of(0.25, -0.5)]);
	await writer.commit();
	await store.saveProject(project);
	const recovery = createSoundscaperProjectRecoveryActions(store);
	const inspected = await recovery.inspect(project.id);
	assert.equal(inspected.candidates[0]?.status, 'repairable');
	const result = await recovery.recover(inspected, 0);
	const playlist = readTrackPlaylists(result.project)[0];
	assert.equal(playlist?.activeId, 'current');
	assert.deepEqual(playlist.playlists.map(entry => entry.id), ['original', 'current']);
	assert.deepEqual(result.project.clips, []);
	const recalled = applySoundscaperProjectCommand(result.project, { type: 'track/playlist-activate', trackId: track.id, id: 'original' });
	assert.deepEqual(recalled.clips.map(clip => clip.id), ['retained-clip']);
	assert.ok(result.changes.some(change => change.path === 'metadata.trackPlaylists[0].playlists[0].state.clips[1]'
		&& change.reasonCode === 'clip-media-unavailable'));
	assert.deepEqual(await store.loadProject(project.id), project);
});

void test('recovery preserves playable alternatives when only the active playlist name is damaged', async context => {
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await store.close(); });
	const source = createAudioSource({ id: 'reed', frameCount: 2, sampleRate: 48_000, channelCount: 1 });
	const clip = createAudioClip({ id: 'retained-clip', sourceId: source.id, durationFrames: 2 });
	const track = createAudioTrack({ id: 'arrangement', clipIds: [clip.id] });
	const original = createSoundscaperProject({ id: 'malformed-active-name', sources: [source], clips: [clip], tracks: [track] });
	const project = applySoundscaperProjectCommand(original, { type: 'track/playlist-create', trackId: track.id,
		mode: 'empty', id: 'current', name: 'Current edit', originalId: 'original', originalName: 'Original edit' });
	const writer = await store.beginSourceWrite(source.storageKey, source);
	await writer.write([Float32Array.of(0.25, -0.5)]);
	await writer.commit();
	await store.saveProject(project);
	const collection = readTrackPlaylists(project)[0];
	assert.ok(collection);
	const damaged = { ...project, metadata: { ...project.metadata,
		trackPlaylists: [{ ...collection, playlists: collection.playlists.map(entry => entry.id === collection.activeId ? { ...entry, name: null } : entry) }],
	} };
	store.memory.projects.set(project.id, damaged);
	const recovery = createSoundscaperProjectRecoveryActions(store);
	const inspection = await recovery.inspect(project.id);
	const result = await recovery.recover(inspection, 0);
	const recovered = readTrackPlaylists(result.project)[0];
	assert.equal(recovered?.activeId, 'current');
	assert.deepEqual(recovered.playlists.map(entry => [entry.id, entry.name]), [['original', 'Original edit'], ['current', 'Recovered playlist']]);
	assert.deepEqual(result.project.clips, []);
	const recalled = applySoundscaperProjectCommand(result.project, { type: 'track/playlist-activate', trackId: track.id, id: 'original' });
	assert.deepEqual(recalled.clips.map(clip => clip.id), ['retained-clip']);
	assert.ok(result.changes.some(change => change.path === 'metadata.trackPlaylists[0].playlists[1].name'));
	assert.deepEqual(await store.loadProject(result.project.id), result.project);
	assert.deepEqual(store.memory.projects.get(project.id), damaged);
});

for (const activeId of ['absent', 'original']) {
	void test(`recovery uses the live playlist marker when the saved active ID names ${activeId}`, async context => {
		const store = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await store.close(); });
		const { project, source, track } = playlistWithLiveAndDormantEdits(activeId);
		const collection = readTrackPlaylists(project)[0];
		assert.ok(collection);
		const writer = await store.beginSourceWrite(source.storageKey, source);
		await writer.write([Float32Array.of(0.25, -0.5)]);
		await writer.commit();
		await store.saveProject(project);
		const damaged = { ...project, metadata: { ...project.metadata,
			trackPlaylists: [{ ...collection, activeId }],
		} };
		store.memory.projects.set(project.id, damaged);

		const recovery = createSoundscaperProjectRecoveryActions(store);
		const inspection = await recovery.inspect(project.id);
		assert.equal(inspection.candidates[0]?.status, 'repairable');
		const result = await recovery.recover(inspection, 0);
		assert.deepEqual(readTrackPlaylists(result.project), [collection]);
		assert.deepEqual(result.project.clips, project.clips);
		const recalled = applySoundscaperProjectCommand(result.project, { type: 'track/playlist-activate', trackId: track.id, id: 'original' });
		assert.deepEqual(recalled.clips.map(clip => clip.id), ['original-clip']);
		assert.ok(result.changes.some(change => change.path === 'metadata.trackPlaylists[0].activeId'
			&& change.reasonCode === 'data-reset'));
		assert.deepEqual(store.memory.projects.get(project.id), damaged);
	});
}

void test('recovery restores a missing live playlist marker without discarding playable alternatives', async context => {
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await store.close(); });
	const { project, source, track } = playlistWithLiveAndDormantEdits('missing-marker');
	const collection = readTrackPlaylists(project)[0];
	assert.ok(collection);
	const writer = await store.beginSourceWrite(source.storageKey, source);
	await writer.write([Float32Array.of(0.25, -0.5)]);
	await writer.commit();
	await store.saveProject(project);
	const damaged = { ...project, metadata: { ...project.metadata,
		trackPlaylists: [{ ...collection, playlists: collection.playlists.map(entry => entry.id === collection.activeId
			? { id: entry.id, name: entry.name } : entry) }],
	} };
	store.memory.projects.set(project.id, damaged);

	const recovery = createSoundscaperProjectRecoveryActions(store);
	const inspection = await recovery.inspect(project.id);
	assert.equal(inspection.candidates[0]?.status, 'repairable');
	const result = await recovery.recover(inspection, 0);
	assert.deepEqual(readTrackPlaylists(result.project), [collection]);
	assert.deepEqual(result.project.clips, project.clips);
	const recalled = applySoundscaperProjectCommand(result.project, { type: 'track/playlist-activate', trackId: track.id, id: 'original' });
	assert.deepEqual(recalled.clips.map(clip => clip.id), ['original-clip']);
	assert.ok(result.changes.some(change => change.path === 'metadata.trackPlaylists[0].playlists[1].state'
		&& change.reasonCode === 'data-reset'));
	assert.deepEqual(store.memory.projects.get(project.id), damaged);
});

void test('recovery does not designate a saved playlist arrangement as the live timeline', () => {
	const { project, source } = playlistWithLiveAndDormantEdits('conflicting-marker');
	const collection = readTrackPlaylists(project)[0];
	const saved = collection?.playlists[0]?.state;
	assert.ok(collection && saved);
	const damaged = { ...project, metadata: { ...project.metadata,
		trackPlaylists: [{ ...collection, playlists: collection.playlists.map(entry => entry.id === collection.activeId ? { ...entry, state: saved } : entry) }],
	} };
	const repaired = repairSoundscaperProject(damaged, new Set([source.id]));
	assert.deepEqual(readTrackPlaylists(repaired.project), []);
	assert.deepEqual(repaired.project.clips, project.clips);
});

void test('recovery rejects duplicate claims to an active playlist with a missing live marker', () => {
	const { project, source } = playlistWithLiveAndDormantEdits('duplicate-active');
	const collection = readTrackPlaylists(project)[0];
	const dormant = collection?.playlists[0];
	assert.ok(collection && dormant);
	const damaged = { ...project, metadata: { ...project.metadata,
		trackPlaylists: [{ ...collection, playlists: [
			{ id: collection.activeId, name: 'Current edit' }, { ...dormant, id: collection.activeId },
		] }],
	} };
	const repaired = repairSoundscaperProject(damaged, new Set([source.id]));
	assert.deepEqual(readTrackPlaylists(repaired.project), []);
	assert.deepEqual(repaired.project.clips, project.clips);
});

void test('recovery retains the live arrangement when the active ID and multiple live markers conflict', () => {
	const { project, source } = playlistWithLiveAndDormantEdits('ambiguous');
	const collection = readTrackPlaylists(project)[0];
	assert.ok(collection);
	const damaged = { ...project, metadata: { ...project.metadata,
		trackPlaylists: [{ ...collection, activeId: 'absent',
			playlists: [...collection.playlists, { id: 'other-live', name: 'Other live edit', state: null }],
		}],
	} };
	const repaired = repairSoundscaperProject(damaged, new Set([source.id]));
	assert.deepEqual(readTrackPlaylists(repaired.project), []);
	assert.deepEqual(repaired.project.clips, project.clips);
	assert.ok(repaired.changes.some(change => change.path === 'metadata.trackPlaylists[0]'));
});

function playlistWithLiveAndDormantEdits(id: string) {
	const source = createAudioSource({ id: 'recovery-reed', frameCount: 2, sampleRate: 48_000, channelCount: 1 });
	const clip = createAudioClip({ id: 'original-clip', sourceId: source.id, durationFrames: 2 });
	const track = createAudioTrack({ id: 'arrangement', clipIds: [clip.id] });
	const original = createSoundscaperProject({ id: `damaged-active-id-${id}`, sources: [source], clips: [clip], tracks: [track] });
	const project = applySoundscaperProjectCommand(original, { type: 'track/playlist-create', trackId: track.id,
		mode: 'duplicate', id: 'current', name: 'Current edit', originalId: 'original', originalName: 'Original edit' });
	return { project, source, track };
}
