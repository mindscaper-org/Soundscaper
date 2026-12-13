/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { changedState, legacyNativeFreeze, nativeFreezeFixture, NOW, state } from './helpers/soundscaper-native-freeze-fixture.ts';

void test('saving unchanged native state on a reopened Freeze skips document clones and serialization', async context => {
	const { frozen, reopen } = await nativeFreezeFixture(context);
	const legacy = legacyNativeFreeze(frozen);
	const authored = createSoundscaperProject({ ...legacy, metadata: { ...legacy.metadata, comments: 'Exact voice notes 🎙 '.repeat(4_096) } });
	const { project, playback } = await reopen(authored);
	assert.equal(playback.getFreezeStatus(project, 'voice'), 'fresh');
	const stringify = JSON.stringify;
	const clone = structuredClone;
	let clonedDocuments = 0;
	let serializedBytes = 0;
	const cloned = context.mock.method(globalThis, 'structuredClone', <Value>(value: Value, options?: StructuredSerializeOptions): Value => {
		if (value === project && new Error().stack?.includes('at applyNativePluginStateCommand')) clonedDocuments += 1;
		return clone(value, options);
	});
	const serialized = context.mock.method(JSON, 'stringify', (value: unknown) => {
		const result = stringify(value);
		if (typeof result === 'string' && value && typeof value === 'object' && 'id' in value && value.id === project.id
			&& new Error().stack?.includes('at applyNativePluginStateCommand')) serializedBytes += Buffer.byteLength(result);
		return result;
	});
	try {
		for (let attempt = 0; attempt < 4; attempt += 1) {
			assert.strictEqual(applySoundscaperProjectCommand(project, { type: 'native-plugin-state/upsert', state: state() }, { now: NOW }), project);
		}
		assert.strictEqual(applySoundscaperProjectCommand(project, { type: 'native-plugin-state/remove', instanceId: 'absent-instance' }, { now: NOW }), project);
	} finally { cloned.mock.restore(); serialized.mock.restore(); }
	const edited = applySoundscaperProjectCommand(project, changedState(), { now: NOW });
	assert.equal(edited.revision, project.revision + 1);
	assert.deepEqual(edited.metadata, project.metadata);
	assert.equal(playback.getFreezeStatus(edited, 'voice'), 'stale');
	assert.equal(playback.getFreezeStatus(project, 'voice'), 'fresh');
	context.diagnostic(`${String(clonedDocuments)} complete document clones and ${String(serializedBytes)} serialized bytes`);
	assert.deepEqual({ clonedDocuments, serializedBytes }, { clonedDocuments: 0, serializedBytes: 0 });
});
