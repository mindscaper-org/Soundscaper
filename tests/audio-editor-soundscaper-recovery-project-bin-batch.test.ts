/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { repairSoundscaperProject } from '../src/soundscaper/editor-project-recovery-repair.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

void test('recovery restores an intact project bin without cloning every intermediate draft', context => {
	const { original, source } = projectBinFixture(32);
	const damaged = { ...original, metadata: { damaged: true } };
	const counts: number[] = [];
	const clone = globalThis.structuredClone;
	const monitor = context.mock.method(globalThis, 'structuredClone', <Value>(value: Value, options?: StructuredSerializeOptions): Value => {
		if (value && typeof value === 'object' && 'id' in value && value.id === original.id && 'projectBin' in value) {
			const bin = value.projectBin;
			if (bin && typeof bin === 'object' && 'clips' in bin && Array.isArray(bin.clips)) counts.push(bin.clips.length);
		}
		return clone(value, options);
	});
	try {
		const result = repairSoundscaperProject(damaged, new Set([source.id]));
		assert.deepEqual(result.project.projectBin, original.projectBin);
		assert.ok(result.changes.some(change => change.path === 'metadata'));
		assert.ok(counts.includes(0));
		assert.ok(counts.includes(32));
		assert.deepEqual(counts.filter(count => count > 0 && count < 32), []);
	} finally { monitor.mock.restore(); }
});

void test('recovery preserves project bin entry order around a malformed clip', () => {
	const { original, source } = projectBinFixture(5);
	const damaged = { ...original, projectBin: { clips: original.projectBin.clips.map((clip, index) =>
		index === 2 ? { ...clip, durationFrames: -1 } : clip) } };
	const result = repairSoundscaperProject(damaged, new Set([source.id]));
	assert.deepEqual(result.project.projectBin.clips, original.projectBin.clips.filter((_, index) => index !== 2));
	assert.ok(result.changes.some(change => change.path === 'projectBin.clips[2]'));
});

void test('archive Recover Copy admits stable Project Bin runs around a malformed range', async context => {
	const count = 96;
	const damagedSlot = 61;
	const { original, source } = projectBinFixture(count);
	const sender = createSoundscaperEphemeralProjectStore();
	const recipient = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await Promise.all([sender.close(), recipient.close()]); });
	const pcm = createFixtureSamples(source.frameCount, (index) => index === 0 ? -0 : (index % 13 - 6) / 8);
	const writer = await sender.beginSourceWrite(source.storageKey, source);
	await writer.write([pcm]);
	await writer.commit();
	const runtime = createSoundscaperScapeNativeRuntime();
	const archive = await runtime.exportScapeProject(original, sender);
	assert.ok(archive.blob);
	const input = await rewriteScapeProjectDocument(archive.blob, (document: unknown) => {
		const { clips } = (document as { projectBin: { clips: Record<string, unknown>[] } }).projectBin;
		clips[damagedSlot]!.sourceStartFrame = source.frameCount;
	});
	const clone = globalThis.structuredClone;
	let partial = 0;
	const monitor = context.mock.method(globalThis, 'structuredClone', <Value>(value: Value, options?: StructuredSerializeOptions): Value => {
		if (value && typeof value === 'object' && 'id' in value && value.id === original.id && 'projectBin' in value) {
			const bin = value.projectBin;
			if (bin && typeof bin === 'object' && 'clips' in bin && Array.isArray(bin.clips)
				&& bin.clips.length > 0 && bin.clips.length < count - 1) partial += 1;
		}
		return clone(value, options);
	});
	const copy = await runtime.importScapeProject(input, recipient, { recover: true }).finally(() => { monitor.mock.restore(); });
	const reopened: unknown = await recipient.loadProject(copy.project.id);
	assert.ok(validateSoundscaperProject(reopened));
	assert.notEqual(reopened.id, original.id);
	assert.deepEqual(reopened.projectBin.clips, original.projectBin.clips.filter((_, position) => position !== damagedSlot));
	assert.deepEqual(await readCustodyPcm(recipient, source), [pcm]);
	context.diagnostic(`${String(partial)} partial Project Bin drafts`);
	assert.ok(partial <= 24, `cloned ${String(partial)} partial Project Bin drafts`);
});

function projectBinFixture(count: number) {
	const source = createAudioSource({ id: 'bin-source', frameCount: 48, sampleRate: 48_000, channelCount: 1 });
	const clips = createFixtureArray(count, (index) => createAudioClip({
		id: `bin-clip-${String(index)}`, title: `Material ${String(index)}`, sourceId: source.id, durationFrames: 4,
	}));
	const original = createSoundscaperProject({ id: 'bulk-recovery-bin', sources: [source], projectBin: { clips } });
	return { original, source };
}
