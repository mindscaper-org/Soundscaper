/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { MessageChannel, type MessagePort } from 'node:worker_threads';

import type { NativeMainMessagePort } from '../../../desktop/native-audio-helper-adapter.ts';
import { createNativePersistentPluginJobRunner } from '../../../desktop/native-helper-persistent-plugin-job.js';
import { openNativePersistentPluginSession } from '../../../desktop/native-plugin-helper-adapter.ts';
import { DesktopPluginRegistry, type PluginScanObservation } from '../../../desktop/plugin-registry.ts';
import { registerTracktionEffectAuthoringIpc, TRACKTION_EFFECT_AUTHORING } from '../../../desktop/tracktion-effect-authoring-ipc.ts';
import { createTracktionPluginLibrary } from '../../../desktop/tracktion-plugin-library.ts';
import { openTracktionProfessionalEffect } from '../../../desktop/tracktion-professional-effect-host.ts';

const effect = { format: 'clap', stableId: 'org.soundscaper.fixture.tracktion-gain', sha256: 'a'.repeat(64) } as const;
const binaryPath = join(tmpdir(), 'tracktion-fixture.clap');

test('Tracktion attaches only exact stereo effect installations admitted by the desktop registry', async () => {
	const blocked = new Set<string>();
	const registry = new DesktopPluginRegistry({ isQuarantined: (digest) => blocked.has(digest) });
	const observation: PluginScanObservation = {
		format: effect.format, stableId: effect.stableId, bundleStableIds: [effect.stableId],
		platform: process.platform, architecture: process.arch, name: 'Gain', vendor: 'Fixture', version: '1.0.0',
		binaryPath, binaryBytes: 32, binarySha256: effect.sha256, identity: { dev: 1, ino: 2 },
		classification: 'effect', topologies: [{ inputChannels: 2, outputChannels: 2 }],
		realtimeSupported: true, offlineSupported: true, reportedLatencyFrames: 0,
		compatibility: 'compatible', descriptorVersion: 3,
	};
	const admission = registry.record(observation);
	assert.ok(admission.status === 'recorded');
	const { installationId } = admission;
	let enabled = true;
	let confirmed = false;
	let authenticated = true;
	let prompts = 0;
	let opened = 0;
	let closed = 0;
	let catalogPrepared = false;
	const initialState = Uint8Array.of(29, 0, 128);
	const library = createTracktionPluginLibrary({
		registry, prepareCatalog: async () => { catalogPrepared = true; }, rebind: async () => catalogPrepared && authenticated,
		scan: async () => undefined, isEnabled: () => enabled, isFormatActive: (format) => format === 'clap',
		authorize: async ({ id }) => {
			prompts += 1;
			if (confirmed) registry.allow(id);
		},
		open: async (id, rate, frames) => {
			opened += 1;
			assert.deepEqual([id, rate, frames], [installationId, 48_000, 128]);
			return { latencyFrames: 0, async process() {}, async saveState() { return initialState; },
				async close() { closed += 1; } };
		},
	});
	assert.equal(await library.canOpenStereo(effect), false);
	assert.equal(catalogPrepared, true, 'saved effects prepare the catalog even before the picker opens');
	assert.deepEqual(await library.catalog(), [{ id: installationId, name: 'Gain', vendor: 'Fixture', format: 'clap', allowed: false }]);
	const { signal } = new AbortController();
	assert.equal(await library.openStereo(effect, 48_000, 128), null);
	assert.equal(await library.authoring?.initialize(installationId, 48_000, signal), null);
	assert.equal(prompts, 1, 'explicit insertion can request an installation grant');
	assert.equal(opened, 0);
	prompts = 0;
	assert.equal(await library.select(installationId, signal), null);
	confirmed = true;
	assert.deepEqual(await library.select(installationId, signal), effect);
	assert.equal(prompts, 2);
	assert.equal((await library.catalog())[0]?.allowed, true);
	assert.equal(await library.canOpenStereo(effect), true);
	assert.ok(await library.openStereo(effect, 48_000, 128));
	authenticated = false;
	await assert.rejects(library.select(installationId, signal), /could not be verified/u);
	assert.equal(await library.openStereo(effect, 48_000, 128), null);
	authenticated = true;
	assert.equal(await library.openStereo({ ...effect, sha256: 'b'.repeat(64) }, 48_000, 128), null);
	assert.equal(await library.openStereo({ ...effect, format: 'vst3' }, 48_000, 128), null);
	assert.equal(await library.canOpenStereo({ ...effect, sha256: 'b'.repeat(64) }), false);
	blocked.add(effect.sha256);
	assert.equal(await library.openStereo(effect, 48_000, 128), null);
	assert.deepEqual(await library.catalog(), []);
	blocked.clear();
	const offlineOnly = { ...effect, stableId: 'org.soundscaper.fixture.offline-gain', sha256: 'c'.repeat(64) };
	const offlineInstall = registry.record({ ...observation, stableId: offlineOnly.stableId, bundleStableIds: [offlineOnly.stableId],
		binarySha256: offlineOnly.sha256, binaryPath: join(tmpdir(), 'tracktion-offline-fixture.clap'), realtimeSupported: false });
	assert.ok(offlineInstall.status === 'recorded');
	registry.allow(offlineInstall.installationId);
	assert.equal(await library.canOpenStereo(offlineOnly), false);
	assert.equal(await library.openStereo(offlineOnly, 48_000, 128, undefined, 'playback'), null);
	assert.deepEqual((await library.authoring?.catalog())?.map(({ id }) => id), [installationId]);
	assert.deepEqual(await library.authoring?.initialize(installationId, 48_000, signal), { identity: effect, bytes: initialState, latencyFrames: 0 });
	assert.equal(closed, 1, 'initial state is captured without keeping an unused host alive');
	enabled = false;
	assert.equal(await library.openStereo(effect, 48_000, 128), null);
	assert.equal(opened, 2);
});

test('Tracktion restores and edits authenticated state on the production helper RPC', async () => {
	let hostClosed = false;
	let latency = 0;
	let gain = 1;
	let vendorCapability: string | null = null;
	let hasVendorUi = false;
	const savedState = Uint8Array.of(2);
	const gainParameter = { index: 0, id: 'gain', name: 'Gain', label: '', minimumValue: 0.25, defaultValue: 0.5, maximumValue: 1, flags: 0 };
	const runner = createNativePersistentPluginJobRunner({
		addonPath: binaryPath, addonSha256: effect.sha256,
		hashFile: async () => ({ byteLength: 32, sha256: effect.sha256 }),
		loadAddon: async () => ({
			async openPluginInstance() { return {}; },
			async pluginLatencyFrames() { return latency; },
			pluginAudioTopology() {
				assert.ok(gain === 2 || gain === 3 || gain === 4);
				return { inputChannels: 2, outputChannels: 2 };
			},
			async loadPluginState(_instance: unknown, input: Uint8Array) {
				assert.deepEqual(input, savedState);
				gain = input[0]!;
				latency = 32;
				return true;
			},
			async savePluginState() { return Uint8Array.of(gain); },
			async pluginCapabilities() { return { parameterCount: 1, hasVendorUi }; },
			async openPluginVendorWindow(_instance: unknown, capability: string) {
				assert.match(capability, /^[a-f0-9-]{36}\.[a-f0-9]{64}$/u);
				vendorCapability = capability;
				return true;
			},
			async closePluginVendorWindow(_instance: unknown, capability: string) {
				assert.equal(capability, vendorCapability);
				vendorCapability = null;
				gain = 3;
				latency = 64;
				return true;
			},
			async describePluginParameters() { return [gainParameter]; },
			async readPluginParameter(_instance: unknown, index: number) {
				assert.equal(index, 0);
				return gain / 4;
			},
			async writePluginParameter(_instance: unknown, index: number, value: number) {
				assert.equal(index, 0);
				gain = value * 4;
				latency = 128;
				return gain / 4;
			},
			async processPluginBlock(_instance: unknown, _frames: number, input: readonly Float32Array[], output: readonly Float32Array[]) {
				for (const [index, source] of input.entries()) output[index]!.set(source.map((sample) => sample * gain));
			},
			async closePluginInstance() { hostClosed = true; },
		}),
	});
	const session = await openNativePersistentPluginSession({
		createChannel: () => {
			const { port1, port2 } = new MessageChannel();
			return { port1: mainPort(port1), port2: mainPort(port2) };
		},
		grant: {
			format: 'clap', stableId: effect.stableId, binaryPath, binaryBytes: 32, binarySha256: effect.sha256,
			identity: { dev: 1, ino: 2 },
		},
		sampleRate: 48_000, maximumFrames: 128,
		supervisor: {
			async runJob(request) {
				const job = runner({ grant: request.grant, ports: request.dataPlaneTransfers?.map(({ port }) => port) ?? [],
					resourcePolicy: request.resourcePolicy });
				const cancel = () => { void job.cancel(); };
				request.signal?.addEventListener('abort', cancel, { once: true });
				try { return await job.completion; }
				finally { request.signal?.removeEventListener('abort', cancel); }
			},
		},
	});
	const processor = await openTracktionProfessionalEffect(session, savedState);
	assert.ok(processor);
	try {
		assert.deepEqual(await processor.saveState(), savedState);
		const input = [Float32Array.of(0.25, 0.3), Float32Array.of(-0.125, 0.1)] as const;
		const output = [new Float32Array(2), new Float32Array(2)] as const;
		assert.equal(processor.latencyFrames, 32);
		await processor.process(input, output);
		assert.deepEqual(output, [Float32Array.of(0.5, 0.6), Float32Array.of(-0.25, 0.2)]);
		const { signal } = new AbortController();
		assert.deepEqual(await processor.readParameters(signal), [{ ...gainParameter, value: 0.5 }]);
		await assert.rejects(processor.updateParameters([{ index: 0, value: 0.1 }], signal), /outside its range/u);
		assert.equal(gain, 2);
		const edited = await processor.updateParameters([{ index: 0, value: 1 }], signal);
		assert.deepEqual(edited, { bytes: Uint8Array.of(4), latencyFrames: 128 });
		await assert.rejects(processor.process(input, output), /changed its latency/u);
		assert.equal(await processor.openVendorWindow(), null);
		hasVendorUi = true;
		const captureVendor = await processor.openVendorWindow();
		assert.ok(captureVendor);
		assert.ok(vendorCapability);
		assert.deepEqual(await captureVendor(), { bytes: Uint8Array.of(3), latencyFrames: 64 });
		assert.equal(vendorCapability, null);
	} finally {
		await processor.close();
	}
	assert.equal(hostClosed, true);
});

test('Tracktion parameter IPC refuses duplicate mutations and aborts outstanding edits with the document', async () => {
	const owner = {};
	const state = Uint8Array.of(3);
	const base = { kind: 'updateParameters', identity: effect, sampleRate: 48_000, bytes: state };
	let invoke: (value: unknown) => Promise<unknown> = () => Promise.reject(new Error('Parameter IPC did not register.'));
	let updates = 0;
	const operations = registerTracktionEffectAuthoringIpc({
		documentFor: () => owner,
		handle(channel, listener) {
			assert.equal(channel, TRACKTION_EFFECT_AUTHORING);
			invoke = async value => await listener({}, value);
		},
	}, {
		async catalog() { return []; },
		async scan() { return []; },
		async initialize() { return null; },
		async parameters() { return []; },
		async updateParameters(request, signal) {
			updates++;
			assert.deepEqual(request, { identity: effect, sampleRate: 48_000, bytes: state, changes: [{ index: 0, value: 0.5 }] });
			await Promise.resolve();
			signal.throwIfAborted();
			return { bytes: state, latencyFrames: 12 };
		},
	});
	await assert.rejects(invoke({ ...base, changes: [{ index: 0, value: 0.5 }, { index: 0, value: 1 }] }), /once per request/u);
	await assert.rejects(invoke({ ...base, changes: [{ index: 0, value: 1.1 }] }), /normalized/u);
	assert.equal(updates, 0);
	const request = { ...base, changes: [{ index: 0, value: 0.5 }] };
	const pending = invoke(request);
	operations.revoke(owner);
	await assert.rejects(pending, { name: 'AbortError' });
	assert.deepEqual(await invoke(request), { bytes: state, latencyFrames: 12 });
	await operations.dispose();
});

test('Tracktion vendor IPC owns one editor by document and releases it before shutdown', async () => {
	const first = {};
	const second = {};
	const state = Uint8Array.of(3);
	const edit = { bytes: state, latencyFrames: 12 };
	let invoke: (owner: object, value: unknown) => Promise<unknown> = () => Promise.reject(new Error('Vendor IPC did not register.'));
	let closed = 0;
	let captured = 0;
	const operations = registerTracktionEffectAuthoringIpc({
		documentFor: owner => owner as object,
		handle(_channel, listener) { invoke = async (owner, value) => await listener(owner, value); },
	}, {
		async catalog() { return []; }, async scan() { return []; }, async initialize() { return null; }, async parameters() { return []; },
		async updateParameters() { return edit; },
		vendor: {
			async open() {
				await Promise.resolve();
				return {
					async capture() { captured++; return edit; },
					async close() { closed++; },
				};
			},
		},
	});
	const request = { kind: 'openVendorWindow', identity: effect, sampleRate: 48_000, bytes: state };
	const id = await invoke(first, request);
	assert.equal(typeof id, 'string');
	await assert.rejects(invoke(first, request), /busy/u);
	assert.equal(await invoke(second, { kind: 'closeVendorWindow', id, save: true }), null);
	assert.equal(closed, 0);
	assert.deepEqual(await invoke(first, { kind: 'closeVendorWindow', id, save: true }), edit);
	assert.equal(captured, 1);
	assert.equal(closed, 1);
	const opening = invoke(first, request);
	operations.revoke(first);
	await assert.rejects(opening, { name: 'AbortError' });
	assert.equal(closed, 2);
	await invoke(second, request);
	await operations.dispose();
	assert.equal(captured, 1);
	assert.equal(closed, 3);
});

function mainPort(port: MessagePort): NativeMainMessagePort {
	return {
		postMessage: (message) => port.postMessage(message),
		start: () => port.start(),
		close: () => port.close(),
		on: (event, listener) => { port.on(event, listener); },
		off: (event, listener) => { port.off(event, listener); },
	};
}
