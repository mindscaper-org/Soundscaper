/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { captureSessionSnapshot, readSessionSnapshots } from '../src/common/editor/session-snapshots.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { rebindSessionSnapshotSourceIdentities } from '../src/soundscaper/editor-session-snapshot-rebind.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

void test('snapshot source rebinding scans the shared archive media once in original source order', () => {
	const now = '2026-12-01T10:00:00.000Z';
	const first = createAudioSource({ id: 'snapshot-first', channelCount: 1, frameCount: 96, sampleRate: 48_000 });
	const second = createAudioSource({ id: 'snapshot-second', channelCount: 1, frameCount: 96, sampleRate: 48_000 });
	const spare = createAudioSource({ id: 'snapshot-spare', channelCount: 1, frameCount: 96, sampleRate: 48_000 });
	const clips = [second, first].map((source, index) => createAudioClip({
		id: `clip-${String(index)}`, sourceId: source.id, durationFrames: 96, timelineStartFrame: index * 96,
	}));
	const tracks = [createAudioTrack({ id: 'voice', clipIds: clips.map(clip => clip.id) })];
	const project = createSoundscaperProject({ id: 'archive-snapshot-rebind', now, sources: [first, spare, second], clips, tracks });
	const snapshots = Array.from({ length: 8 }, (_, index) => {
		const snapshot = captureSessionSnapshot(project,
			{ id: `snapshot-${String(index)}`, name: `Take ${String(index)}`, createdAt: now }, [second.id, first.id]);
		return index === 0 ? { ...snapshot, sourceIds: ['retained-second', first.id],
			sourceBindings: { 'retained-second': second.id } } : snapshot;
	});
	const sourceIdMap = new Map([[first.id, 'imported-first'], [second.id, 'imported-second'],
		['retained-second', 'imported-second']]);
	let spareIdReads = 0;
	const rebound = { ...project, metadata: { ...project.metadata, sessionSnapshots: snapshots },
		sources: project.sources.map(source => source.id === spare.id ? new Proxy(source, {
			get(target, key, receiver) {
				if (key === 'id') spareIdReads += 1;
				return Reflect.get(target, key, receiver);
			},
		}) : { ...source, id: sourceIdMap.get(source.id) ?? source.id }) };
	const seen: string[][] = [];
	rebindSessionSnapshotSourceIdentities(rebound, sourceIdMap, view => {
		const sources = view.sources as readonly { id: string }[];
		seen.push(sources.map(source => source.id));
	});
	assert.deepEqual(seen, Array.from({ length: 8 }, () => ['imported-first', 'imported-second']));
	const importedSnapshots = readSessionSnapshots(rebound);
	const expectedSourceIds = Array.from({ length: 8 }, () => ['imported-second', 'imported-first']);
	assert.deepEqual(importedSnapshots.map(snapshot => snapshot.sourceIds), expectedSourceIds);
	assert.deepEqual(importedSnapshots.map(snapshot =>
		(snapshot.state.clips as readonly { sourceId: string }[]).map(clip => clip.sourceId)), expectedSourceIds);
	assert.equal(spareIdReads, 1);
});
