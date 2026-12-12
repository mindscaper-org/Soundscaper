/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioSource } from '../src/common/editor/project-media-factory.ts';
import { repairSoundscaperProject } from '../src/soundscaper/editor-project-recovery-repair.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

void test('repair admits intact sources without cloning a growing project for each source', context => {
	const sources = Array.from({ length: 32 }, (_, index) => createAudioSource({
		id: `source-${String(index)}`, frameCount: 2, sampleRate: 48_000, channelCount: 1,
	}));
	const original = createSoundscaperProject({ id: 'bulk-recovery-sources', sources });
	const damaged = { ...original, metadata: { damaged: true } };
	const clone = globalThis.structuredClone;
	const observedSourceCounts: number[] = [];
	const observation = context.mock.method(globalThis, 'structuredClone', <Value>(value: Value, options?: StructuredSerializeOptions): Value => {
		if (value && typeof value === 'object' && 'id' in value && value.id === original.id
			&& 'sources' in value && Array.isArray(value.sources)) observedSourceCounts.push(value.sources.length);
		return clone(value, options);
	});
	try {
		const repaired = repairSoundscaperProject(damaged, new Set(sources.map(source => source.id)));
		assert.deepEqual(repaired.project.sources, original.sources);
		assert.ok(repaired.changes.some(change => change.path === 'metadata'));
		assert.ok(observedSourceCounts.includes(0));
		assert.ok(observedSourceCounts.includes(sources.length));
		assert.deepEqual(observedSourceCounts.filter(count => count > 0 && count < sources.length), []);
	} finally { observation.mock.restore(); }
});

void test('repair still salvages intact sources on both sides of a damaged source descriptor', () => {
	const sources = Array.from({ length: 3 }, (_, index) => createAudioSource({
		id: `source-${String(index)}`, frameCount: 2, sampleRate: 48_000, channelCount: 1,
	}));
	const original = createSoundscaperProject({ id: 'isolated-recovery-source', sources });
	const damaged = { ...original, sources: sources.map((source, index) => index === 1 ? { ...source, sampleRate: -1 } : source) };
	const repaired = repairSoundscaperProject(damaged, new Set(sources.map(source => source.id)));
	assert.deepEqual(repaired.project.sources, [original.sources[0], original.sources[2]]);
	assert.ok(repaired.changes.some(change => change.path === 'sources[1]'));
});
