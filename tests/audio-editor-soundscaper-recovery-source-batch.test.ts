/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { repairSoundscaperProject } from '../src/soundscaper/editor-project-recovery-repair.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { independentlyHashPcm } from './helpers/audio-render-custody.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

void test('repair admits intact sources in bulk without indexing playlist source frames when they are unused', context => {
	const sources = createFixtureArray(32, (index) => createAudioSource({
		id: `source-${String(index)}`, frameCount: 2, sampleRate: 48_000, channelCount: 1,
	}));
	const original = createSoundscaperProject({ id: 'bulk-recovery-sources', sources });
	const damaged = { ...original, metadata: { damaged: true } };
	const clone = globalThis.structuredClone;
	const available = new Set(sources.map(source => source.id));
	const set = Map.prototype.set;
	let indexedPlaylistSources = 0;
	const playlistFrames = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, id: unknown, frames: unknown) {
		if (typeof id === 'string' && available.has(id) && frames === 2) indexedPlaylistSources += 1;
		return set.call(this, id, frames);
	});
	const observedSourceCounts: number[] = [];
	const observation = context.mock.method(globalThis, 'structuredClone', <Value>(value: Value, options?: StructuredSerializeOptions): Value => {
		if (value && typeof value === 'object' && 'id' in value && value.id === original.id
			&& 'sources' in value && Array.isArray(value.sources)) observedSourceCounts.push(value.sources.length);
		return clone(value, options);
	});
	try {
		const repaired = repairSoundscaperProject(damaged, available);
		assert.deepEqual(repaired.project.sources, original.sources);
		assert.ok(repaired.changes.some(change => change.path === 'metadata'));
		assert.ok(observedSourceCounts.includes(0));
		assert.ok(observedSourceCounts.includes(sources.length));
		assert.deepEqual(observedSourceCounts.filter(count => count > 0 && count < sources.length), []);
		context.diagnostic(`${String(indexedPlaylistSources)} unused playlist source frame entries`);
		assert.equal(indexedPlaylistSources, 0);
	} finally { observation.mock.restore(); playlistFrames.mock.restore(); }
});

void test('repair still salvages intact sources on both sides of a damaged source descriptor', () => {
	const sources = createFixtureArray(3, (index) => createAudioSource({
		id: `source-${String(index)}`, frameCount: 2, sampleRate: 48_000, channelCount: 1,
	}));
	const original = createSoundscaperProject({ id: 'isolated-recovery-source', sources });
	const damaged = { ...original, sources: sources.map((source, index) => index === 1 ? { ...source, sampleRate: -1 } : source) };
	const repaired = repairSoundscaperProject(damaged, new Set(sources.map(source => source.id)));
	assert.deepEqual(repaired.project.sources, [original.sources[0], original.sources[2]]);
	assert.ok(repaired.changes.some(change => change.path === 'sources[1]'));
});

void test('Recover Copy admits intact PCM runs while restoring one missing storage key in order', async context => {
	const sender = createSoundscaperEphemeralProjectStore();
	const recipient = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await Promise.all([sender.close(), recipient.close()]); });
	const count = 96;
	const missingSlot = 5;
	const repairedSlot = 61;
	const frameCount = 4;
	const media = createFixtureArray(count, (index) => {
		const pcm = Float32Array.of(index / 128, -0, -0.5, 0.125);
		const source = createAudioSource({ id: `recording-${String(index)}`, frameCount, sampleRate: 48_000,
			channelCount: 1, contentSha256: independentlyHashPcm([pcm], frameCount) });
		const clip = createAudioClip({ id: `clip-${source.id}`, sourceId: source.id, durationFrames: frameCount,
			timelineStartFrame: index * frameCount });
		return { pcm, source, clip };
	});
	for (const { pcm, source } of media) {
		const writer = await sender.beginSourceWrite(source.storageKey, source);
		await writer.write([pcm]);
		await writer.commit();
	}
	const clips = media.map(({ clip }) => clip);
	const project = createSoundscaperProject({ id: 'recover-source-runs', sources: media.map(({ source }) => source), clips,
		tracks: [createAudioTrack({ id: 'recordings', clipIds: clips.map(({ id }) => id) })] });
	const runtime = createSoundscaperScapeNativeRuntime();
	const exported = await runtime.exportScapeProject(project, sender);
	assert.ok(exported.blob);
	const edited = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
		const { sources } = document as { sources: Record<string, unknown>[] };
		sources[missingSlot]!.contentSha256 = 'f'.repeat(64);
		delete sources[repairedSlot]!.storageKey;
	});
	let partiallyAdmittedSources = 0;
	const clone = globalThis.structuredClone;
	const observation = context.mock.method(globalThis, 'structuredClone', <Value>(value: Value, options?: StructuredSerializeOptions): Value => {
		if (value !== null && typeof value === 'object' && 'id' in value && value.id === project.id
			&& 'sources' in value && Array.isArray(value.sources) && value.sources.length > 0 && value.sources.length < count - 1
			&& 'tracks' in value && Array.isArray(value.tracks) && value.tracks.length === 0) partiallyAdmittedSources += 1;
		return clone(value, options);
	});
	const result = await runtime.importScapeProject(edited, recipient, { recover: true }).finally(() => { observation.mock.restore(); });
	const reopened: unknown = await recipient.loadProject(result.project.id);
	assert.ok(validateSoundscaperProject(reopened));
	assert.notEqual(reopened.id, project.id);
	const expected = media.filter((_, index) => index !== missingSlot);
	assert.deepEqual(reopened.sources, expected.map(({ source }) => source));
	assert.deepEqual(reopened.clips, expected.map(({ clip }) => clip));
	assert.equal(await recipient.getSourceMetadata(media[missingSlot]!.source.storageKey), null);
	for (const { pcm, source } of expected) assert.deepEqual(await readCustodyPcm(recipient, source), [pcm]);
	const changes = result.recoveryChanges as readonly ProjectRecoveryChange[] | undefined;
	assert.deepEqual(changes?.filter(({ path }) => path.endsWith('.storageKey')).map(({ path, reasonCode }) => [path, reasonCode]),
		[[`sources[${String(repairedSlot)}].storageKey`, 'data-reset']]);
	context.diagnostic(`${String(partiallyAdmittedSources)} partial PCM source drafts`);
	assert.ok(partiallyAdmittedSources <= 24, `cloned ${String(partiallyAdmittedSources)} partial PCM source drafts`);
});
