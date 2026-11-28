/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import type {
	TracktionClipPage, TracktionClipView, TracktionProjectBridge, TracktionProjectCommand, TracktionProjectPage,
	TracktionProjectReply, TracktionTrackView,
} from '../src/soundscaper/tracktion-project-contract.ts';
import { readTracktionWorkspaceAfterHistoryEdit, type TracktionWorkspace } from '../src/soundscaper/tracktion-workspace.ts';

const voice = { id: '100', name: 'Voice', clipCount: 3 };
const music = { id: '101', name: 'Music', clipCount: 1 };
const first = { id: '1', name: 'First', start: 0, end: 64, sourceOffset: 0 };
const second = { id: '2', name: 'Second', start: 64, end: 128, sourceOffset: 0 };
const third = { id: '3', name: 'Third', start: 128, end: 192, sourceOffset: 0 };
const project = { revision: 7, sampleRate: 48_000, canUndo: true, canRedo: false, nextOffset: null, tracks: [voice, music] };
const workspace: TracktionWorkspace = { sessionId: 'session', name: 'Project', project, tracks: project.tracks,
	selectedTrack: voice, clips: [first, second, third], recentClips: [{ trackId: music.id, clips: [{ ...first, id: '4' }] }] };
const undo = { revision: 8, itemId: null, history: { canUndo: true, canRedo: true } };

function refresh(tracks: readonly TracktionTrackView[], rows: readonly TracktionClipView[]) {
	const requests: TracktionProjectCommand[] = [];
	const page: TracktionProjectPage = { ...project, ...undo.history, revision: 8, tracks };
	const bridge: TracktionProjectBridge = {
		async request<Command extends TracktionProjectCommand>(command: Command): Promise<TracktionProjectReply<Command>> {
			requests.push(command);
			if (command.kind === 'project') return page as TracktionProjectReply<Command>;
			assert.equal(command.kind, 'clips');
			assert.equal(command.revision, 8);
			const end = command.offset + 2;
			const clips: TracktionClipPage = { revision: 8, nextOffset: end < rows.length ? end : null,
				clips: rows.slice(command.offset, end) };
			return clips as TracktionProjectReply<Command>;
		},
	};
	return { bridge, requests };
}

void test('history uses the refreshed clip placement and retains unchanged rows across clip pages', async () => {
	const changed = { ...second, end: 112 };
	const { bridge, requests } = refresh(project.tracks, [{ ...first }, changed, { ...third }]);
	const updated = await readTracktionWorkspaceAfterHistoryEdit(bridge, workspace, undo);
	assert.deepEqual(updated.clips, [first, changed, third]);
	assert.equal(updated.clips[0], first);
	assert.equal(updated.clips[1], changed);
	assert.equal(updated.clips[2], third);
	assert.deepEqual(updated.recentClips, []);
	assert.equal(updated.project.revision, 8);
	assert.equal(updated.project.canRedo, true);
	assert.deepEqual(requests.map(({ kind, ...request }) => [kind, 'offset' in request && request.offset]),
		[['project', 0], ['clips', 0], ['clips', 2]]);
});

void test('history keeps engine order when it restores, moves or removes clip rows', async () => {
	const restored = { ...first, id: '5', name: 'Restored' };
	const shifted = { ...first, sourceOffset: 3 };
	const { bridge } = refresh(project.tracks, [{ ...third }, restored, shifted]);
	const updated = await readTracktionWorkspaceAfterHistoryEdit(bridge, workspace, undo);
	assert.deepEqual(updated.clips, [third, restored, shifted]);
	assert.equal(updated.clips[0], third);
	assert.equal(updated.clips[1], restored);
	assert.equal(updated.clips[2], shifted);
});

void test('a history refresh with an unchanged selected lane retains its clip list', async () => {
	const remaining = { ...music, clipCount: 0 };
	const { bridge } = refresh([voice, remaining], [{ ...first }, { ...second }, { ...third }]);
	const updated = await readTracktionWorkspaceAfterHistoryEdit(bridge, workspace, undo);
	assert.equal(updated.clips, workspace.clips);
	assert.deepEqual(updated.tracks, [voice, remaining]);
	assert.deepEqual(updated.recentClips, []);
});

void test('history loads the replacement lane if the previously selected track disappears', async () => {
	const moved = { ...first };
	const { bridge, requests } = refresh([music], [moved]);
	const updated = await readTracktionWorkspaceAfterHistoryEdit(bridge, workspace, undo);
	assert.equal(updated.selectedTrack, music);
	assert.equal(updated.clips[0], moved);
	assert.deepEqual(requests.at(-1), { kind: 'clips', sessionId: workspace.sessionId, trackId: music.id, revision: 8, offset: 0 });
});
