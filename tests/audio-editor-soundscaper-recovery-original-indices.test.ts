/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { readSoundscaperRecoveryAvailableMediaSources } from '../src/soundscaper/editor-project-recovery-media.ts';
import { repairSoundscaperProject } from '../src/soundscaper/editor-project-recovery-repair.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

void test('recovery reports damaged sources and clips by their original document positions', async context => {
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await store.close(); });
	const unavailable = createAudioSource({ id: 'missing-pcm', frameCount: 8, channelCount: 1 });
	const malformed = createAudioSource({ id: 'invalid-format-tag', frameCount: 8, channelCount: 1 });
	const retained = createAudioSource({ id: 'available-pcm', frameCount: 8, channelCount: 1 });
	for (const source of [malformed, retained]) {
		const writer = await store.beginSourceWrite(source.storageKey, source);
		await writer.write([Float32Array.of(0, 0.125, 0.25, 0.5, 0, -0.5, -0.25, -0.125)]);
		await writer.commit();
	}
	const clips = inventory('timeline');
	const binClips = inventory('bin');
	const track = createAudioTrack({ id: 'voice', clipIds: clips.map(clip => clip.id) });
	const original = createSoundscaperProject({ id: 'repair-original-indices', sources: [unavailable, malformed, retained],
		clips, tracks: [track], projectBin: { clips: binClips } });
	const damaged = { ...original,
		sources: original.sources.map((source, index) => index === 1 ? { ...source, mimeType: '' } : source),
		clips: original.clips.map((clip, index) => index === 1 ? { ...clip, durationFrames: -1 } : clip),
		projectBin: { clips: original.projectBin.clips.map((clip, index) => index === 1 ? { ...clip, durationFrames: -1 } : clip) },
	};
	const available = await readSoundscaperRecoveryAvailableMediaSources(store, damaged);
	assert.deepEqual(available, new Set([malformed.id, retained.id]));
	const repaired = repairSoundscaperProject(damaged, available);
	assert.deepEqual(repaired.project.sources, [original.sources[2]]);
	assert.deepEqual(repaired.project.clips, [original.clips[2]]);
	assert.deepEqual(repaired.project.projectBin.clips, [original.projectBin.clips[2]]);
	const pathsFor = (reasonCode: string) => repaired.changes.filter(change => change.reasonCode === reasonCode)
		.map(change => change.path);
	assert.deepEqual(pathsFor('media-unavailable'), ['sources[0]']);
	assert.deepEqual(pathsFor('clip-media-unavailable'), ['clips[0]']);
	assert.deepEqual(pathsFor('bin-media-unavailable'), ['projectBin.clips[0]']);
	assert.deepEqual(pathsFor('data-reset').filter(path => /^(?:sources|clips|projectBin\.clips)\[/u.test(path)),
		['sources[1]', 'clips[1]', 'projectBin.clips[1]']);

	function inventory(prefix: string) {
		return [unavailable, retained, retained].map((source, index) => createAudioClip({
			id: `${prefix}-${String(index)}`, sourceId: source.id, durationFrames: 2, timelineStartFrame: index * 2,
		}));
	}
});

void test('Recover Copy omits malformed source references and preserves their intact sibling clips', async context => {
	const sender = createSoundscaperEphemeralProjectStore();
	const recipient = createSoundscaperEphemeralProjectStore();
	context.after(async () => { try { await sender.close(); } finally { await recipient.close(); } });
	const pcm = Float32Array.of(-0, 0.125, -0.5, 0.375);
	const source = createAudioSource({ id: 'dialogue', frameCount: pcm.length, channelCount: 1 });
	const writer = await sender.beginSourceWrite(source.storageKey, source);
	await writer.write([pcm]);
	await writer.commit();
	const clips = ['invalid-timeline-reference', 'retained-timeline'].map((id, index) => createAudioClip({
		id, sourceId: source.id, durationFrames: pcm.length, timelineStartFrame: index * pcm.length,
	}));
	const bin = ['invalid-bin-reference', 'retained-bin'].map(id => createAudioClip({
		id, sourceId: source.id, durationFrames: pcm.length, binItemId: `${id}-item`,
	}));
	const original = createSoundscaperProject({ id: 'malformed-clip-sources', sources: [source], clips, projectBin: { clips: bin },
		tracks: [createAudioTrack({ id: 'voice', clipIds: clips.map(({ id }) => id) })] });
	const runtime = createSoundscaperScapeNativeRuntime();
	const saved = await runtime.exportScapeProject(original, sender);
	assert.ok(saved.blob);
	const damaged = await rewriteScapeProjectDocument(saved.blob, (document: unknown) => {
		const raw = document as { clips: { sourceId: unknown }[]; projectBin: { clips: { sourceId: unknown }[] } };
		raw.clips[0]!.sourceId = { toString: null };
		raw.projectBin.clips[0]!.sourceId = [source.id];
	});

	const recovered = await runtime.importScapeProject(damaged, recipient, { recover: true });
	const reopened: unknown = await recipient.loadProject(recovered.project.id);
	assert.ok(validateSoundscaperProject(reopened));
	assert.notEqual(reopened.id, original.id);
	assert.deepEqual(reopened.clips, [clips[1]]);
	assert.deepEqual(reopened.tracks[0]?.clipIds, [clips[1]?.id]);
	assert.deepEqual(reopened.projectBin.clips, [bin[1]]);
	assertPcmChannelsEqual(await readCustodyPcm(recipient, source), [pcm], source.id);
	const changes = (recovered.recoveryChanges as readonly ProjectRecoveryChange[] | undefined) ?? [];
	assert.deepEqual(changes.filter(({ path }) => path === 'clips[0]' || path === 'projectBin.clips[0]')
		.map(({ path, reasonCode }) => [path, reasonCode]), [['clips[0]', 'clip-media-unavailable'], ['projectBin.clips[0]', 'bin-media-unavailable']]);
});

void test('Recover Copy skips source comparisons when its report already identifies the repaired source', async context => {
	const sender = createSoundscaperEphemeralProjectStore();
	const recipient = createSoundscaperEphemeralProjectStore();
	context.after(async () => { try { await sender.close(); } finally { await recipient.close(); } });
	const samples = Float32Array.of(-0, 0.125, -0.5, 0.375);
	const sources = createFixtureArray(96, (index) => createAudioSource({ id: `reported-source-${String(index)}`,
		name: `Voice ${String(index)}`, frameCount: samples.length, channelCount: 1 }));
	const clips = sources.map((source, index) => createAudioClip({ id: `voice-${String(index)}`, sourceId: source.id,
		durationFrames: samples.length, timelineStartFrame: index * samples.length }));
	const intended = createSoundscaperProject({ id: 'recovery-source-report', sources, clips,
		tracks: [createAudioTrack({ id: 'voice', clipIds: clips.map(({ id }) => id) })] });
	for (const source of sources) {
		const writer = await sender.beginSourceWrite(source.storageKey, source);
		await writer.write([samples]);
		await writer.commit();
	}
	const runtime = createSoundscaperScapeNativeRuntime();
	const saved = await runtime.exportScapeProject(intended, sender);
	assert.ok(saved.blob);
	const damaged = await rewriteScapeProjectDocument(saved.blob, (document: unknown) => {
		const raw = document as { sources: { name: unknown }[] };
		raw.sources.at(-1)!.name = null;
	});

	let sourceComparisons = 0;
	const ownKeys = Reflect.ownKeys;
	const measured = context.mock.method(Reflect, 'ownKeys', (target: object) => {
		const keys = ownKeys(target);
		if (keys.includes('storageKey') && keys.includes('name')) {
			const stack = new Error().stack;
			if (stack?.includes('at sameSnapshotValue') && stack.includes('at report')) sourceComparisons += 1;
		}
		return keys;
	});
	let recovered;
	try { recovered = await runtime.importScapeProject(damaged, recipient, { recover: true }); }
	finally { measured.mock.restore(); }
	const reopened: unknown = await recipient.loadProject(recovered.project.id);
	assert.ok(validateSoundscaperProject(reopened));
	const original = sources.at(-1)!;
	assert.deepEqual(reopened.sources, [...intended.sources.slice(0, -1), { ...original, name: original.id }]);
	assert.deepEqual(reopened.clips, intended.clips);
	for (const source of [sources[0]!, original]) assertPcmChannelsEqual(await readCustodyPcm(recipient, source), [samples], source.id);
	const changes = (recovered.recoveryChanges as readonly ProjectRecoveryChange[] | undefined) ?? [];
	assert.deepEqual(changes.filter(({ path }) => path.startsWith('sources')).map(({ path, reasonCode }) => [path, reasonCode]),
		[[`sources[${String(sources.length - 1)}].name`, 'media-name-reset']]);
	context.diagnostic(`${String(sourceComparisons)} source record enumerations while constructing the recovery report`);
	assert.equal(sourceComparisons, 0);
});
