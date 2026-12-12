/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { repairSoundscaperProject } from '../src/soundscaper/editor-project-recovery-repair.ts';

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

function projectBinFixture(count: number) {
	const source = createAudioSource({ id: 'bin-source', frameCount: 48, sampleRate: 48_000, channelCount: 1 });
	const clips = Array.from({ length: count }, (_, index) => createAudioClip({
		id: `bin-clip-${String(index)}`, title: `Material ${String(index)}`, sourceId: source.id, durationFrames: 4,
	}));
	const original = createSoundscaperProject({ id: 'bulk-recovery-bin', sources: [source], projectBin: { clips } });
	return { original, source };
}
