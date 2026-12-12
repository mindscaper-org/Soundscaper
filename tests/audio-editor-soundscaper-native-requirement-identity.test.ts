/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { reconcileSoundscaperNativePluginRequirements } from '../src/soundscaper/editor-native-plugin-playback.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

void test('native requirement and feature IDs share the exact same instance identity', () => {
	const sha256 = 'f'.repeat(64);
	const native = Array.from({ length: 16 }, (_, index) => ({
		instanceId: `rack-unit-${String(index)}`, format: index % 2 ? 'vst3' as const : 'clap' as const,
		stablePluginId: 'test.native', binarySha256: 'a'.repeat(64),
		enabled: true, bypassed: false, continuity: 'live' as const, latencySamples: 0,
		stateBody: { kind: 'native-plugin-state' as const, bodyId: `native-plugin-state:${sha256}`, sha256, byteLength: 4 },
	}));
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
