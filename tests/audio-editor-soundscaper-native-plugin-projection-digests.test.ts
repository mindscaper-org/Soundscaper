/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
	acceptNativePluginPortOffer,
	createNativePluginEffectNode,
	registerNativePluginRuntimeIdentity,
	releaseNativePluginRuntime,
	waitForNativePluginRuntime,
} from '../src/common/editor/native-plugin-realtime-node.js';
import { PROJECT_FEATURE_CAPABILITY_IDS } from '../src/common/editor/project-feature-capabilities.ts';
import { createSoundscaperPlaybackProjectService } from '../src/soundscaper/editor-project-playback.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { captureTestProperty } from './helpers/test-property-override.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

test('native playback and export reuse admitted instance identities while checking live attachment', async context => {
	const instanceIds = createFixtureArray(32, (index) => `desktop-projection-instance-${String(index)}`);
	const sha256 = 'c'.repeat(64);
	const stateBody = { kind: 'native-plugin-state', bodyId: `native-plugin-state:${sha256}`, sha256, byteLength: 4 };
	const nativePluginStates = instanceIds.map(instanceId => ({
		instanceId, format: 'clap', stablePluginId: 'org.example.effect', binarySha256: 'b'.repeat(64),
		stateBody, enabled: true, bypassed: false, continuity: 'live', latencySamples: 128,
	}));
	const effects = nativePluginStates.map(({ instanceId, format, stablePluginId, binarySha256 }, index) => ({
		id: `effect-${String(index)}`, type: 'native-plugin', enabled: true, bypassed: false,
		params: { instanceId, latencyFrames: 128 }, context: { format, stablePluginId, binarySha256 },
	}));
	const project = createSoundscaperProject({
		id: 'desktop-native-mix', sampleRate: 48_000,
		sources: [{ id: 'voice', storageKey: 'voice', sampleRate: 48_000, frameCount: 48, channelCount: 1 }],
		clips: [{ id: 'voice-clip', sourceId: 'voice', durationFrames: 48 }],
		tracks: effects.map((effect, index) => ({
			id: `track-${String(index)}`, type: 'audio',
			clipIds: index === 0 ? ['voice-clip'] : [], effects: [effect],
		})),
		nativePluginStates,
	});
	const saved = structuredClone(project);
	const expected = instanceIds.map(instanceId => {
		const digest = createHash('sha256').update(instanceId, 'utf8').digest('hex');
		return { requirementId: `soundscaper.native-plugin.${digest}`, featureId: `org.soundscaper.native-plugin.clap.${digest}` };
	});
	const playback = createSoundscaperPlaybackProjectService();
	const projectors = [playback.projectForPlayback, playback.projectForAudioRenderedFallbackDelivery, playback.projectForVideoRenderedFallbackDelivery];
	const lookup = new Set(instanceIds);
	const encode = TextEncoder.prototype.encode;
	let encodingCount = 0;
	let encodedBytes = 0;
	const probe = context.mock.method(TextEncoder.prototype, 'encode', function (this: TextEncoder, value?: string) {
		const bytes = encode.call(this, value);
		if (value !== undefined && lookup.has(value) && new Error().stack?.includes('instanceDigest')) {
			encodingCount++;
			encodedBytes += bytes.byteLength;
		}
		return bytes;
	});
	const set = Map.prototype.set;
	let transientStateRows = 0;
	const stateIndex = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
		if (typeof key === 'string' && lookup.has(key) && new Error().stack?.includes('at projectNativePluginPlayback')) transientStateRows++;
		return set.call(this, key, value);
	});
	const add = Set.prototype.add;
	let baseCapabilityWrites = 0;
	const baseCapabilityCounts: number[] = [];
	const capabilityProbe = context.mock.method(Set.prototype, 'add', function (this: Set<unknown>, value: unknown) {
		if (value === PROJECT_FEATURE_CAPABILITY_IDS.audioAutomation
			&& new Error().stack?.split('\n').slice(0, 5).some(line => line.includes('editor-project-feature-compatibility.ts'))) {
			baseCapabilityWrites++;
		}
		return add.call(this, value);
	});
	let temporaryAvailabilityRows = 0;
	const originalFlatMap = Array.prototype.flatMap;
	Array.prototype.flatMap = new Proxy(originalFlatMap, {
		apply(target, receiver: unknown, args) {
			const first = Array.isArray(receiver) ? receiver[0] as { requirementId?: string } | undefined : undefined;
			if (Array.isArray(receiver) && first?.requirementId === expected[0]?.requirementId
				&& new Error().stack?.includes('projectNativePluginPlayback')) temporaryAvailabilityRows += receiver.length;
			return Reflect.apply(target, receiver, args) as unknown;
		},
	});
	const exactAvailability = (available: boolean) => {
		const previousCapabilityWrites = baseCapabilityWrites;
		for (const projectFor of projectors) {
			const projection = projectFor(project);
			const report = projection.featureRequirementsReport;
			assert.ok(report);
			assert.deepEqual(report.items.map(({ requirementId, featureId }) => ({ requirementId, featureId })), expected);
			assert.deepEqual(report.items.map(({ availability }) => availability === 'available'),
				instanceIds.map((_, index) => available && index === 0));
			assert.deepEqual(projection.project.nativePluginStates.map(state => state.continuity),
				instanceIds.map((_, index) => available && index === 0 ? 'live' : 'bypass'));
			const bypasses = projection.project.tracks.map(track => {
				assert.ok(Array.isArray(track.effects));
				const effect = track.effects[0] as { bypassed?: boolean } | undefined;
				return effect?.bypassed;
			});
			assert.deepEqual(bypasses, instanceIds.map((_, index) => !available || index !== 0));
		}
		baseCapabilityCounts.push(baseCapabilityWrites - previousCapabilityWrites);
	};
	class WorkletFixture {
		readonly port = {
			onmessage: null as ((event: { data: unknown }) => void) | null,
			postMessage: (message: { type: string }) => {
				if (message.type === 'native-plugin-attach') this.port.onmessage?.({ data: { type: 'native-plugin-attached', generation: 1 } });
			},
		};
		disconnect() {}
	}
	const restoreAudioWorkletNode = captureTestProperty(globalThis, 'AudioWorkletNode');
	Object.defineProperty(globalThis, 'AudioWorkletNode', { configurable: true, value: WorkletFixture });
	const instanceId = instanceIds[0]!;
	try {
		exactAvailability(false);
		registerNativePluginRuntimeIdentity(instanceId, 'clap');
		assert.equal(acceptNativePluginPortOffer({
			instanceId, purpose: 'plugin-rpc', transport: 'message-port', portContractVersion: 1, generation: 1,
		}, [{ postMessage() {}, close() {} }]), true);
		createNativePluginEffectNode({ sampleRate: 48_000 }, effects[0]!);
		await waitForNativePluginRuntime(instanceId);
		exactAvailability(true);
		releaseNativePluginRuntime(instanceId);
		exactAvailability(false);
	} finally {
		capabilityProbe.mock.restore();
		Array.prototype.flatMap = originalFlatMap;
		stateIndex.mock.restore();
		probe.mock.restore();
		releaseNativePluginRuntime(instanceId);
		restoreAudioWorkletNode();
	}
	assert.deepEqual(project, saved);
	assert.deepEqual({ encodingCount, encodedBytes, transientStateRows }, { encodingCount: 0, encodedBytes: 0, transientStateRows: 0 });
	assert.equal(temporaryAvailabilityRows, 0, 'playback and delivery admit native availability rows without temporary lists');
	assert.deepEqual(baseCapabilityCounts, [3, 6, 3], 'only a live plug-in requires merging native availability into the base profile');
});
