/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import type {
	TracktionClipPage, TracktionProjectBridge, TracktionProjectCommand, TracktionProjectPage, TracktionProjectReply,
} from '../src/soundscaper/tracktion-project-contract.ts';
import { readTracktionWorkspaceAfterClipEdit, type TracktionWorkspace } from '../src/soundscaper/tracktion-workspace.ts';

const clip = { id: '1', name: 'Dialogue', start: 0, end: 16, sourceOffset: 3 };
const remaining = { ...clip, id: '3', start: 128, end: 144 };
const destinationClip = { ...clip, id: '2', name: 'Music', start: 16, end: 32 };
const source = { id: '100', name: 'Voice', clipCount: 2 };
const target = { id: '101', name: 'Music', clipCount: 1 };
const tracks = [source, target];
const history = { canUndo: true, canRedo: false };
const project = { ...history, revision: 1, sampleRate: 48_000, nextOffset: null, tracks };
const workspace: TracktionWorkspace = { sessionId: 'session', name: 'Project', project, tracks, selectedTrack: source,
	clips: [clip, remaining], recentClips: [{ trackId: target.id, clips: [destinationClip] }] };
const localOnly: TracktionProjectBridge = { async request() { return assert.fail('The acknowledged placement needs no bridge requests'); } };

void test('a whole-clip range acknowledgement removes exactly those rows and preserves the other track', async () => {
	const updated = await readTracktionWorkspaceAfterClipEdit(localOnly, workspace, {
		revision: 2, itemId: null, history, removedClipIds: [clip.id, remaining.id],
	});
	assert.deepEqual(updated.clips, []);
	assert.deepEqual(updated.selectedTrack, { ...source, clipCount: 0 });
	assert.equal(updated.tracks[1], target);
	assert.equal(updated.project.tracks[1], target);
	assert.equal(updated.recentClips, workspace.recentClips);
	assert.equal(updated.project.revision, 2);
});

void test('an overlap Paste merges acknowledged insertions with the existing rows in their final order', async () => {
	const first = { ...clip, id: '4', start: 64, end: 80 };
	const second = { ...clip, id: '5', start: 128, end: 144 };
	const updated = await readTracktionWorkspaceAfterClipEdit(localOnly, workspace, {
		revision: 2, itemId: null, history, pastedClips: [{ clip: first, index: 1 }, { clip: second, index: 3 }],
	});
	assert.deepEqual(updated.clips, [clip, first, remaining, second]);
	assert.deepEqual(updated.selectedTrack, { ...source, clipCount: 4 });
	assert.equal(updated.project.tracks[0], updated.selectedTrack);
	assert.equal(updated.project.revision, 2);
	assert.equal(updated.recentClips, workspace.recentClips);
});

void test('a cross-track Move updates cached source and destination rows from its acknowledgement', async () => {
	const moved = { ...clip, start: 128, end: 144 };
	const updated = await readTracktionWorkspaceAfterClipEdit(localOnly, workspace, {
		revision: 2, itemId: null, history, placedClip: { clip: moved, index: 1 },
	}, { trackId: target.id, removedFromSource: clip.id });
	assert.deepEqual(updated.clips, [destinationClip, moved]);
	assert.deepEqual(updated.recentClips, [{ trackId: source.id, clips: [remaining] }]);
	assert.deepEqual(updated.tracks, [{ ...source, clipCount: 1 }, { ...target, clipCount: 2 }]);
	assert.deepEqual(updated.project.tracks, updated.tracks);
	assert.equal(updated.selectedTrack, updated.tracks[1]);
	assert.equal(updated.project.revision, 2);
});

for (const move of [true, false]) {
	void test(`an acknowledged ${move ? 'Move' : 'Duplicate'} reads only the cold destination clips`, async () => {
		const placed = { ...clip, id: move ? clip.id : '4', start: 64, end: 80 };
		const requests: TracktionProjectCommand[] = [];
		const bridge: TracktionProjectBridge = {
			async request<Command extends TracktionProjectCommand>(command: Command): Promise<TracktionProjectReply<Command>> {
				requests.push(command);
				assert.equal(command.kind, 'clips');
				const page: TracktionClipPage = { revision: 2, clips: [destinationClip, placed], nextOffset: null };
				return page as TracktionProjectReply<Command>;
			},
		};
		const updated = await readTracktionWorkspaceAfterClipEdit(bridge, { ...workspace, recentClips: [] }, {
			revision: 2, itemId: move ? null : placed.id, history, placedClip: { clip: placed, index: 1 },
		}, { trackId: target.id, removedFromSource: move ? clip.id : undefined });
		assert.deepEqual(requests, [{ kind: 'clips', sessionId: 'session', revision: 2, trackId: target.id, offset: 0 }]);
		assert.deepEqual(updated.clips, [destinationClip, placed]);
		assert.deepEqual(updated.tracks, [move ? { ...source, clipCount: 1 } : source, { ...target, clipCount: 2 }]);
		assert.deepEqual(updated.project.tracks, updated.tracks);
		assert.equal(updated.project.revision, 2);
		assert.deepEqual(updated.recentClips, [{ trackId: source.id, clips: move ? [remaining] : [clip, remaining] }]);
	});
}

void test('a stale cold destination read refreshes the actual workspace revision', async () => {
	const placed = { ...clip, id: '4', start: 64, end: 80 };
	const newTracks = [source, { ...target, clipCount: 2 }];
	const requests: TracktionProjectCommand[] = [];
	const bridge: TracktionProjectBridge = {
		async request<Command extends TracktionProjectCommand>(command: Command): Promise<TracktionProjectReply<Command>> {
			requests.push(command);
			if (command.kind === 'project') {
				const page: TracktionProjectPage = { ...project, revision: 3, tracks: newTracks };
				return page as TracktionProjectReply<Command>;
			}
			assert.equal(command.kind, 'clips');
			if (command.revision === 2) throw new Error('The Tracktion project revision has changed');
			assert.equal(command.revision, 3);
			const page: TracktionClipPage = { revision: 3, clips: [destinationClip, placed], nextOffset: null };
			return page as TracktionProjectReply<Command>;
		},
	};
	const updated = await readTracktionWorkspaceAfterClipEdit(bridge, { ...workspace, recentClips: [] }, {
		revision: 2, itemId: placed.id, history, placedClip: { clip: placed, index: 1 },
	}, { trackId: target.id });
	assert.deepEqual(requests.map((command) => command.kind), ['clips', 'project', 'clips']);
	assert.equal(updated.project.revision, 3);
	assert.deepEqual(updated.tracks, newTracks);
	assert.deepEqual(updated.clips, [destinationClip, placed]);
});

void test('an acknowledged same-track Move uses the returned order and leaves the clip count stable', async () => {
	const moved = { ...clip, start: 256, end: 272 };
	const updated = await readTracktionWorkspaceAfterClipEdit(localOnly, workspace, {
		revision: 2, itemId: null, history, placedClip: { clip: moved, index: 1 },
	});
	assert.deepEqual(updated.clips, [remaining, moved]);
	assert.equal(updated.tracks, tracks);
	assert.equal(updated.recentClips, workspace.recentClips);
});

void test('an acknowledged Duplicate can select an empty destination and preserve its source lane', async () => {
	const empty = { ...target, clipCount: 0 };
	const current = { ...workspace, tracks: [source, empty], project: { ...project, tracks: [source, empty] }, recentClips: [] };
	const copy = { ...clip, id: '4', start: 64, end: 80 };
	const updated = await readTracktionWorkspaceAfterClipEdit(localOnly, current, {
		revision: 2, itemId: copy.id, history, placedClip: { clip: copy, index: 0 },
	}, { trackId: empty.id });
	assert.deepEqual(updated.clips, [copy]);
	assert.deepEqual(updated.recentClips, [{ trackId: source.id, clips: workspace.clips }]);
	assert.equal(updated.tracks[0], source);
	assert.deepEqual(updated.selectedTrack, { ...empty, clipCount: 1 });
});
