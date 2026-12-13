/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { captureSessionSnapshot, readSessionSnapshots } from '../src/common/editor/session-snapshots.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { rebindSessionSnapshotSourceIdentities } from '../src/soundscaper/editor-session-snapshot-rebind.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';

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

void test('Scape Open stops checking source replacements at the first collision in each saved arrangement', async context => {
	const now = '2026-12-13T10:00:00.000Z';
	const sender = createSoundscaperEphemeralProjectStore();
	const clean = createSoundscaperEphemeralProjectStore();
	const occupied = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await Promise.all([sender.close(), clean.close(), occupied.close()]); });
	const pcm = Float32Array.of(0.125, -0, -0.5, 0.75);
	const held = Float32Array.of(0.5, -0.25, 0, 0.25);
	const sources = Array.from({ length: 64 }, (_, index) => createAudioSource({
		id: `archive-source-${String(index)}`, sampleRate: 48_000, frameCount: pcm.length, channelCount: 1,
	}));
	const clips = sources.map(({ id }, index) => createAudioClip({
		id: `clip-${id}`, sourceId: id, durationFrames: pcm.length, timelineStartFrame: index * pcm.length,
	}));
	const project = createSoundscaperProject({ id: 'archive-collision-rebind', now, sources, clips,
		tracks: [createAudioTrack({ id: 'voice', clipIds: clips.map(({ id }) => id) })] });
	const ids = sources.map(({ id }) => id);
	let saved = project;
	for (let index = 0; index < 8; index += 1) {
		saved = applySoundscaperProjectCommand(saved, {
			type: 'project/snapshot-create',
			id: `archive-snapshot-${String(index)}`, name: `Take ${String(index)}`, createdAt: now,
		}, { now });
	}
	const snapshots = readSessionSnapshots(saved);
	assert.equal(snapshots.length, 8);
	for (const source of sources) {
		const writer = await sender.beginSourceWrite(source.storageKey, source);
		await writer.write([pcm]);
		await writer.commit();
	}
	const first = sources[0]!;
	const competitor = await occupied.beginSourceWrite(first.storageKey, first);
	await competitor.write([held]);
	await competitor.commit();
	const runtime = createSoundscaperScapeNativeRuntime();
	const archive = await runtime.exportScapeProject(saved, sender);
	assert.ok(archive.blob);

	const iteratorDescriptor = Object.getOwnPropertyDescriptor(Map.prototype, Symbol.iterator);
	assert.ok(iteratorDescriptor);
	const nativeIterator = Map.prototype[Symbol.iterator];
	const visited: number[] = [];
	Object.defineProperty(Map.prototype, Symbol.iterator, {
		...iteratorDescriptor,
		value(this: Map<unknown, unknown>) {
			const iterator = nativeIterator.call(this);
			if (this.size === ids.length && this.has(first.id) && new Error().stack?.includes('at rebindSoundscaperFreezeSourceIdentities')) {
				const index = visited.push(0) - 1;
				const advance = iterator.next.bind(iterator);
				Object.defineProperty(iterator, 'next', { value() {
					const result = advance();
					if (!result.done) visited[index] = (visited[index] ?? 0) + 1;
					return result;
				} });
			}
			return iterator;
		},
	});

	try {
		const reopened = await runtime.importScapeProject(archive.blob, clean, { recover: false });
		assert.deepEqual(reopened.project, { ...saved, metadata: { ...saved.metadata,
			sessionSnapshots: snapshots.map(snapshot => ({ ...snapshot, sourceBindings: {} })),
		} });
		assert.deepEqual(visited.splice(0), Array<number>(snapshots.length + 1).fill(ids.length));
		const imported = await runtime.importScapeProject(archive.blob, occupied, { recover: false });
		const loaded: unknown = await occupied.loadProject(imported.project.id);
		assert.ok(validateSoundscaperProject(loaded));
		const remapped = loaded.sources[0];
		assert.ok(remapped && remapped.id !== first.id);
		const expectedIds = [remapped.id, ...ids.slice(1)];
		assert.deepEqual(loaded.sources.map(({ id }) => id), expectedIds);
		assert.deepEqual(loaded.clips.map(({ sourceId }) => sourceId), expectedIds);
		for (const snapshot of readSessionSnapshots(loaded)) {
			assert.deepEqual(snapshot.sourceIds, expectedIds);
			assert.deepEqual((snapshot.state.clips as readonly { sourceId: string }[]).map(({ sourceId }) => sourceId), expectedIds);
		}
		assert.deepEqual((await occupied.readSourceChunk(remapped.storageKey, 0))?.channels, [pcm]);
		assert.deepEqual((await occupied.readSourceChunk(first.storageKey, 0))?.channels, [held]);
		assert.deepEqual(visited, Array<number>(snapshots.length + 1).fill(1));
	} finally { Object.defineProperty(Map.prototype, Symbol.iterator, iteratorDescriptor); }
});
