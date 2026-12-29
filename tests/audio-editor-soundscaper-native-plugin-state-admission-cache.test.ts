/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeSoundscaperNativePluginStates } from '../src/soundscaper/editor-native-plugin-state.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

void test('native plug-in state already admitted by the project keeps its detached descriptor list', () => {
	const sha256 = 'a'.repeat(64);
	const body = { kind: 'native-plugin-state', bodyId: `native-plugin-state:${sha256}`, byteLength: 4, sha256 };
	const input = createFixtureArray(64, (index) => ({
		instanceId: `channel-insert-${String(index)}`, format: 'clap', stablePluginId: 'org.example.dynamics',
		binarySha256: 'b'.repeat(64), stateBody: body, enabled: true, bypassed: false, continuity: 'live', latencySamples: index,
	}));
	const project = createSoundscaperProject({ id: 'admitted-native-states', nativePluginStates: input });
	const before = structuredClone(project.nativePluginStates);
	body.byteLength = 999;
	assert.deepEqual(project.nativePluginStates, before);
	assert.equal(validateSoundscaperProject(project), true);
	const normalized = normalizeSoundscaperNativePluginStates(project.nativePluginStates);
	assert.equal(normalized, project.nativePluginStates, 'the project already owns a closed immutable copy');
	assert.ok(Object.isFrozen(normalized) && Object.isFrozen(normalized[0]) && Object.isFrozen(normalized[0]?.stateBody));
	const reloaded = structuredClone(project.nativePluginStates);
	assert.deepEqual(normalizeSoundscaperNativePluginStates(reloaded), normalized);
	assert.notEqual(normalizeSoundscaperNativePluginStates(reloaded), reloaded);
	assert.throws(() => normalizeSoundscaperNativePluginStates([...reloaded, reloaded[0]]), /listed more than once/u);
	assert.throws(() => normalizeSoundscaperNativePluginStates([{ ...reloaded[0], stateBody: { ...body, sha256: 'c'.repeat(64) } }]), /derived from its SHA-256/u);
});
