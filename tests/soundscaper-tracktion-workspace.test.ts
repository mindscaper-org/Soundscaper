/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import type {
	TracktionClipPage, TracktionProjectBridge, TracktionProjectCommand, TracktionProjectPage, TracktionProjectReply,
} from '../src/soundscaper/tracktion-project-contract.ts';
import {
	readTracktionWorkspaceAfterClipEdit, readTracktionWorkspaceAfterTrackInsertion, readTracktionWorkspaceWithCachedTracks, type TracktionWorkspace,
} from '../src/soundscaper/tracktion-workspace.ts';

void test('trimming applies the ordered clip returned by the edit across a clip page boundary', async () => {
	const clips = Array.from({ length: 65 }, (_, index) => ({
		id: String(index + 1), name: `Clip ${index + 1}`, start: index * 16, end: index * 16 + 64, sourceOffset: 5,
	}));
	const track = { id: '150', name: 'Audio track', clipCount: clips.length };
	const project: TracktionProjectPage = { revision: 7, sampleRate: 48_000, canUndo: true, canRedo: true, nextOffset: null, tracks: [track] };
	const workspace: TracktionWorkspace = { sessionId: 'session', name: 'Project', project, tracks: [track],
		selectedTrack: track, recentClips: [], clips };
	const original = clips.at(63);
	assert.ok(original);
	const clip = { ...original, start: original.start + 24, end: original.end - 8, sourceOffset: 29 };
	const noRead: TracktionProjectBridge = { async request() { return assert.fail('An acknowledged trim requires no bridge requests'); } };
	const updated = await readTracktionWorkspaceAfterClipEdit(noRead, workspace, {
		revision: 8, itemId: null, history: { canUndo: true, canRedo: false }, trimmedClip: { clip, index: 64 },
	});
	assert.deepEqual(updated.clips, [...clips.slice(0, 63), clips[64], clip]);
	assert.equal(updated.clips[64], clip);
	assert.equal(updated.selectedTrack, track);
	assert.equal(updated.tracks, workspace.tracks);
	assert.deepEqual(updated.project, { ...project, revision: 8, canRedo: false });
});

void test('importing applies the ordered clip and track count without rereading a dense workspace', async () => {
	const tracks = Array.from({ length: 129 }, (_, index) => ({ id: String(index + 1), name: `Track ${index + 1}`, clipCount: 0 }));
	const clips = Array.from({ length: 1499 }, (_, index) => ({
		id: String(index + 200), name: `Clip ${index + 1}`, start: index * 32, end: index * 32 + 32, sourceOffset: 0,
	}));
	const selectedTrack = { id: '129', name: 'Track 129', clipCount: clips.length };
	tracks[128] = selectedTrack;
	const project: TracktionProjectPage = { revision: 7, sampleRate: 48_000, canUndo: false, canRedo: true, nextOffset: 64, tracks: tracks.slice(0, 64) };
	const recentClips = [{ trackId: '1', clips: clips.slice(0, 1) }];
	const workspace: TracktionWorkspace = { sessionId: 'session', name: 'Project', project, tracks, selectedTrack, clips, recentClips };
	const noRead: TracktionProjectBridge = { async request() { return assert.fail('An acknowledged import requires no bridge requests'); } };
	const clip = { id: '2000', name: 'Tracktion resolved name', start: 33, end: 62, sourceOffset: 0 };
	const history = { canUndo: true, canRedo: false };
	const updated = await readTracktionWorkspaceAfterClipEdit(noRead, workspace, {
		revision: 8, itemId: clip.id, history, importedClip: { clip, index: 2 },
	});
	assert.deepEqual(updated.clips, [...clips.slice(0, 2), clip, ...clips.slice(2)]);
	assert.deepEqual(updated.selectedTrack, { ...selectedTrack, clipCount: 1500 });
	assert.equal(updated.tracks.at(-1), updated.selectedTrack);
	assert.equal(updated.project.tracks, project.tracks);
	assert.deepEqual(updated.project, { ...project, ...history, revision: 8 });
	assert.equal(updated.recentClips, recentClips);
});

void test('a trim refresh reads all track metadata if the engine advances beyond its revision', async () => {
	const tracks = Array.from({ length: 33 }, (_, index) => ({ id: String(index + 1), name: `Track ${index + 1}`, clipCount: 1 }));
	const project = { revision: 7, sampleRate: 48_000, canUndo: true, canRedo: false, nextOffset: 32, tracks: tracks.slice(0, 32) };
	const clip = { id: '1/0', name: 'Original', start: 0, end: 512, sourceOffset: 0 };
	const workspace: TracktionWorkspace = {
		sessionId: 'session', name: 'Project', project, tracks, selectedTrack: tracks[0], clips: [clip],
		recentClips: [{ trackId: '33', clips: [clip] }],
	};
	const commands: TracktionProjectCommand[] = [];
	const bridge: TracktionProjectBridge = {
		async request<Command extends TracktionProjectCommand>(command: Command): Promise<TracktionProjectReply<Command>> {
			commands.push(command);
			assert.ok(command.kind === 'project' || command.kind === 'clips');
			const reply: TracktionProjectPage | TracktionClipPage = command.kind === 'project'
				? command.offset === 0 ? { ...project, revision: 9 }
					: { ...project, revision: 9, nextOffset: null, tracks: [{ id: '33', name: 'Recovered on track 33', clipCount: 2 }] }
				: { revision: 9, nextOffset: null, clips: [{ ...clip, start: 16 }] };
			return reply as TracktionProjectReply<Command>;
		},
	};
	const refreshed = await readTracktionWorkspaceAfterClipEdit(bridge, workspace, { revision: 8, itemId: null });
	assert.equal(refreshed.project.revision, 9);
	assert.equal(refreshed.tracks.at(-1)?.clipCount, 2);
	assert.equal(refreshed.clips[0]?.start, 16);
	assert.deepEqual(refreshed.recentClips, []);
	assert.deepEqual(commands, [
		{ kind: 'project', sessionId: 'session', offset: 0 },
		{ kind: 'project', sessionId: 'session', offset: 32 },
		{ kind: 'clips', sessionId: 'session', revision: 9, trackId: '1', offset: 0 },
	]);
});

void test('deleting a clip reuses the remaining clips outside the first track page', async () => {
	const tracks = Array.from({ length: 65 }, (_, index) => ({ id: String(index + 1), name: `Track ${index + 1}`, clipCount: 0 }));
	const selectedTrack = { id: '65', name: 'Track 65', clipCount: 2 };
	tracks[64] = selectedTrack;
	const project = { revision: 7, sampleRate: 48_000, canUndo: false, canRedo: true, nextOffset: 64, tracks: tracks.slice(0, 64) };
	const retained = { id: 'retained', name: 'Kept', start: 20, end: 40, sourceOffset: 8 };
	const workspace: TracktionWorkspace = {
		sessionId: 'session', name: 'Project', project, tracks, selectedTrack, recentClips: [],
		clips: [{ ...retained, id: 'removed', name: 'Deleted', start: 0, end: 20 }, retained],
	};
	const refreshedPage: TracktionProjectPage = { ...project, revision: 8, canUndo: true, canRedo: false };
	const bridge: TracktionProjectBridge = {
		async request<Command extends TracktionProjectCommand>(command: Command): Promise<TracktionProjectReply<Command>> {
			assert.deepEqual(command, { kind: 'project', sessionId: 'session', offset: 0 });
			return refreshedPage as TracktionProjectReply<Command>;
		},
	};
	const updated = await readTracktionWorkspaceAfterClipEdit(bridge, workspace, { revision: 8, itemId: null }, { removedFromSource: 'removed' });
	assert.deepEqual(updated.clips, [retained]);
	assert.equal(updated.clips[0], retained);
	assert.equal(updated.selectedTrack?.clipCount, 1);
	assert.equal(updated.tracks.at(-1), updated.selectedTrack);
	assert.equal(updated.project, refreshedPage);

	const noRead: TracktionProjectBridge = { async request() { return assert.fail('The current edit reply is sufficient'); } };
	const acknowledgement = { revision: 8, itemId: null, history: { canUndo: true, canRedo: false } };
	const deleted = await readTracktionWorkspaceAfterClipEdit(noRead, workspace, acknowledgement, { removedFromSource: 'removed' });
	assert.deepEqual(deleted, updated);
	const mixed = await readTracktionWorkspaceWithCachedTracks(noRead, workspace, acknowledgement);
	assert.equal(mixed.clips, workspace.clips);
	assert.equal(mixed.tracks, workspace.tracks);
	assert.deepEqual(mixed.project, refreshedPage);
});

void test('track insertions preserve track and clip selection across the project page boundary', async () => {
	const tracks = Array.from({ length: 64 }, (_, index) => ({ id: String(index + 1), name: `Track ${index + 1}`, clipCount: 0 }));
	const source = { id: '63', name: 'Track 63', clipCount: 1 };
	tracks[62] = source;
	const originalClip = { id: 'a', name: 'Source', start: 0, end: 32, sourceOffset: 0 };
	const copiedClip = { ...originalClip, id: 'b' };
	const project: TracktionProjectPage = { revision: 7, sampleRate: 48_000, canUndo: false, canRedo: true, nextOffset: null, tracks };
	const workspace: TracktionWorkspace = {
		sessionId: 'session', name: 'Project', project, tracks, selectedTrack: source, clips: [originalClip], recentClips: [],
	};
	const history = { canUndo: true, canRedo: false };
	const duplicate = { id: '65', name: 'Track 63 copy', clipCount: 1 };
	const commands: TracktionProjectCommand[] = [];
	const bridge: TracktionProjectBridge = {
		async request<Command extends TracktionProjectCommand>(command: Command): Promise<TracktionProjectReply<Command>> {
			commands.push(command);
			assert.equal(command.kind, 'clips');
			const reply: TracktionClipPage = { revision: 8, nextOffset: null, clips: [copiedClip] };
			return reply as TracktionProjectReply<Command>;
		},
	};
	const copied = await readTracktionWorkspaceAfterTrackInsertion(bridge, workspace, {
		revision: 8, itemId: duplicate.id, history, insertion: { index: 63, track: duplicate },
	});
	assert.deepEqual(copied.tracks.slice(-3), [source, duplicate, tracks[63]]);
	assert.equal(copied.project.tracks.at(-1), duplicate);
	assert.equal(copied.project.nextOffset, 64);
	assert.equal(copied.selectedTrack, duplicate);
	assert.deepEqual(copied.clips, [copiedClip]);
	assert.deepEqual(copied.recentClips, [{ trackId: source.id, clips: [originalClip] }]);
	const newTrack = { id: '66', name: 'New track', clipCount: 0 };
	const appended = await readTracktionWorkspaceAfterTrackInsertion(bridge, copied, {
		revision: 9, itemId: newTrack.id, history, insertion: { index: 65, track: newTrack },
	});
	assert.equal(appended.tracks.at(-1), newTrack);
	assert.equal(appended.project.tracks.at(-1), duplicate);
	assert.equal(appended.selectedTrack, newTrack);
	assert.deepEqual(appended.clips, []);
	assert.deepEqual(commands, [{ kind: 'clips', sessionId: 'session', revision: 8, trackId: duplicate.id, offset: 0 }]);
});
