/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { reconcileSoundscaperNativePluginRequirements } from '../src/soundscaper/editor-native-plugin-playback.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

function nativeStates(count: number) {
	const sha256 = 'f'.repeat(64);
	return createFixtureArray(count, (index) => ({
		instanceId: `rack-unit-${String(index)}`, format: index % 2 ? 'vst3' as const : 'clap' as const,
		stablePluginId: 'test.native', binarySha256: 'a'.repeat(64),
		enabled: true, bypassed: false, continuity: 'live' as const, latencySamples: 0,
		stateBody: { kind: 'native-plugin-state' as const, bodyId: `native-plugin-state:${sha256}`, sha256, byteLength: 4 },
	}));
}

void test('native requirement and feature IDs share the exact same instance identity', () => {
	const native = nativeStates(16);
	const project = createSoundscaperProject({ id: 'native-requirement-identities', nativePluginStates: native });
	let reads = 0;
	const observed = { ...project, nativePluginStates: project.nativePluginStates.map(state => new Proxy(state, {
		get(target, key, receiver) {
			if (key === 'instanceId') reads += 1;
			return Reflect.get(target, key, receiver);
		},
	})) };
	const manifest = reconcileSoundscaperNativePluginRequirements(observed, project.featureRequirements);
	assert.deepEqual(manifest, project.featureRequirements);
	assert.deepEqual(manifest.requirements.map(({ id, featureId }) => [id, featureId]), native.map(state => {
		const digest = createHash('sha256').update(state.instanceId, 'utf8').digest('hex');
		return [`soundscaper.native-plugin.${digest}`, `org.soundscaper.native-plugin.${state.format}.${digest}`];
	}));
	assert.equal(reads, native.length);
});

void test('desktop project admission serializes each expected native requirement once', async context => {
	const nativePluginStates = nativeStates(64);
	const store = createSoundscaperEphemeralProjectStore();
	context.after(() => store.close());
	const project = createSoundscaperProject({ id: 'reopened-native-requirements', nativePluginStates });
	await store.saveProject(project);
	const reopened = structuredClone(await store.loadProject(project.id));
	const stringify = JSON.stringify;
	let rowSerializations = 0;
	const probe = context.mock.method(JSON, 'stringify', (...args: Parameters<typeof JSON.stringify>) => {
		const value: unknown = args[0];
		if (value && typeof value === 'object' && 'id' in value && typeof value.id === 'string'
			&& value.id.startsWith('soundscaper.native-plugin.')) rowSerializations += 1;
		return stringify(...args);
	});
	try { assert.ok(validateSoundscaperProject(reopened)); }
	finally { probe.mock.restore(); }
	assert.deepEqual(reopened, project);
	assert.equal(rowSerializations, nativePluginStates.length * 4);
	assert.ok(validateSoundscaperProject(reopened));
	const { requirements } = reopened.featureRequirements;
	for (const changes of [{ displayName: 'Another plug-in' }, { featureId: 'org.soundscaper.native-plugin.vst3.conflict' }]) {
		assert.throws(() => validateSoundscaperProject({ ...reopened, featureRequirements: {
			schemaVersion: 2, requirements: [{ ...requirements[0], ...changes }, ...requirements.slice(1)],
		} }), /reserved native plug-in requirement conflicts/u);
	}
});
