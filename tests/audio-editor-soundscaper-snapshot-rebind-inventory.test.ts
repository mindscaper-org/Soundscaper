/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAdmChna, createRiffAxmlChunk, createRiffChnaChunk } from '../src/common/editor/adm-metadata.ts';
import { createImportedAdmPassthroughMetadata } from '../src/common/editor/controller/import/internal/wav-import-metadata.ts';
import { captureSessionSnapshot, readSessionSnapshots, snapshotProjectState } from '../src/common/editor/session-snapshots.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { inspectWavBlobPcm } from '../src/common/editor/wav-import.js';
import { encodeWav } from '../src/common/editor/wav.js';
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

void test('Scape Open only rebinds saved arrangements affected by a source collision', async context => {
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
	const untouchedIds = ids.slice(1);
	const untouched = createSoundscaperProject({ ...project, sources: sources.slice(1), clips: clips.slice(1),
		tracks: [createAudioTrack({ id: 'voice', clipIds: clips.slice(1).map(({ id }) => id) })] });
	const untouchedSnapshot = captureSessionSnapshot(untouched,
		{ id: 'archive-parallel-snapshot', name: 'Parallel material', createdAt: now }, untouchedIds);
	saved = { ...saved, metadata: { ...saved.metadata,
		sessionSnapshots: [...readSessionSnapshots(saved), untouchedSnapshot],
	} };
	assert.ok(validateSoundscaperProject(saved));
	const snapshots = readSessionSnapshots(saved);
	assert.equal(snapshots.length, 9);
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
	const archiveMaps = new WeakSet<object>();
	let archiveLookups = 0;
	const get = Map.prototype.get;
	const probe = context.mock.method(Map.prototype, 'get', function(this: Map<unknown, unknown>, id: unknown) {
		if (archiveMaps.has(this) && new Error().stack?.includes('at rebindSessionSnapshotSourceIdentities')) archiveLookups += 1;
		return get.call(this, id);
	});
	const visited: number[] = [];
	Object.defineProperty(Map.prototype, Symbol.iterator, {
		...iteratorDescriptor,
		value(this: Map<unknown, unknown>) {
			const iterator = nativeIterator.call(this);
			if (this.size < untouchedIds.length || !this.has(ids[1]!)) return iterator;
			const stack = new Error().stack;
			if (this.size === ids.length && stack?.includes('at rebindSessionSnapshotSourceIdentities')
				&& !stack.includes('at rebindSoundscaperFreezeSourceIdentities')) archiveMaps.add(this);
			if (stack?.includes('at rebindSoundscaperFreezeSourceIdentities')) {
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
		const cleanScans = visited.splice(0);
		assert.equal(archiveLookups, 0, 'an unchanged arrangement needs no source identity lookups');
		const imported = await runtime.importScapeProject(archive.blob, occupied, { recover: false });
		const loaded: unknown = await occupied.loadProject(imported.project.id);
		assert.ok(validateSoundscaperProject(loaded));
		const remapped = loaded.sources[0];
		assert.ok(remapped && remapped.id !== first.id);
		const expectedIds = [remapped.id, ...ids.slice(1)];
		assert.deepEqual(loaded.sources.map(({ id }) => id), expectedIds);
		assert.deepEqual(loaded.clips.map(({ sourceId }) => sourceId), expectedIds);
		for (const snapshot of readSessionSnapshots(loaded)) {
			const scoped = snapshot.id === untouchedSnapshot.id ? untouchedIds : expectedIds;
			assert.deepEqual(snapshot.sourceIds, scoped);
			assert.deepEqual((snapshot.state.clips as readonly { sourceId: string }[]).map(({ sourceId }) => sourceId), scoped);
		}
		assert.deepEqual((await occupied.readSourceChunk(remapped.storageKey, 0))?.channels, [pcm]);
		assert.deepEqual((await occupied.readSourceChunk(first.storageKey, 0))?.channels, [held]);
		assert.deepEqual((await occupied.readSourceChunk(untouchedIds[0]!, 0))?.channels, [pcm]);
		const recalled = applySoundscaperProjectCommand(loaded, { type: 'project/snapshot-restore', id: untouchedSnapshot.id }, { now });
		assert.deepEqual(recalled.clips.map(({ sourceId }) => sourceId), untouchedIds);
		assert.deepEqual(cleanScans, [ids.length], 'an exact Open checks source identities only for its root project');
		assert.deepEqual(visited, Array<number>(snapshots.length).fill(1), 'the unaffected arrangement needs no Freeze rebinding');
		context.diagnostic(`${String(archiveLookups)} shared archive source lookups across eight remapped snapshots`);
		assert.equal(archiveLookups, ids.length * 8);
	} finally {
		probe.mock.restore();
		Object.defineProperty(Map.prototype, Symbol.iterator, iteratorDescriptor);
	}
});

void test('an unchanged snapshot source ID still refreshes its ADM storage key after Scape Open', async context => {
	const now = '2026-12-13T10:00:00.000Z';
	const sender = createSoundscaperEphemeralProjectStore();
	const receiver = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await Promise.all([sender.close(), receiver.close()]); });
	const pcm = Float32Array.of(0.125, -0, -0.5, 0.75);
	const wave = encodeWav([pcm], { container: 'bw64', sampleRate: 48_000, bitDepth: 24, dither: 'none',
		preDataChunks: createRiffChnaChunk(createAdmChna({ layout: 'mono' })),
		trailingChunks: createRiffAxmlChunk({ programmeName: 'Narration', layout: 'mono' }) });
	const descriptor = await inspectWavBlobPcm(new Blob([Uint8Array.from(wave)]));
	assert.equal(descriptor.adm?.valid, true);
	const source = createAudioSource({ id: 'narration', storageKey: 'prior-narration-storage',
		mimeType: 'audio/wav', sampleRate: 48_000, frameCount: pcm.length, channelCount: 1, sampleFormat: 'int24' });
	const clip = createAudioClip({ id: 'speech', sourceId: source.id, durationFrames: pcm.length });
	const adm = createImportedAdmPassthroughMetadata({ candidate: descriptor.adm, descriptor, source, project: { revision: 0 } });
	assert.ok(adm?.mode === 'passthrough');
	const project = createSoundscaperProject({ id: 'adm-snapshot-archive', revision: 1, now, masterChannels: 1,
		sources: [source], clips: [clip], tracks: [createAudioTrack({ id: 'programme', clipIds: [clip.id] })], metadata: { adm } });
	const snapshot = captureSessionSnapshot(project, { id: 'narration-edit', name: 'Narration edit', createdAt: now }, [source.id]);
	const saved = { ...project, metadata: { ...project.metadata, sessionSnapshots: [snapshot] } };
	assert.ok(validateSoundscaperProject(saved));
	const writer = await sender.beginSourceWrite(source.storageKey, source);
	await writer.write([pcm]);
	await writer.commit();
	const runtime = createSoundscaperScapeNativeRuntime();
	const archive = await runtime.exportScapeProject(saved, sender);
	assert.ok(archive.blob);
	const opened = await runtime.importScapeProject(archive.blob, receiver, { recover: false });
	const reopened = snapshotProjectState(opened.project, readSessionSnapshots(opened.project)[0]!);
	assert.ok(validateSoundscaperProject(reopened));
	assert.equal(reopened.sources[0]?.id, source.id);
	assert.equal(reopened.sources[0]?.storageKey, source.id);
	assert.deepEqual(reopened.metadata.adm, { ...adm, source: { ...adm.source, storageKey: source.id } });
	assert.deepEqual((await receiver.readSourceChunk(source.id, 0))?.channels, [pcm]);
});
