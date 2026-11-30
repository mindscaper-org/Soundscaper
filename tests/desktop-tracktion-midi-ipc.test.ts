/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { TRACKTION_MIDI_INSTRUMENT } from '../src/common/editor/tracktion-midi-instrument-contract.ts';
import type { NativePluginPersistentSession } from '../desktop/native-plugin-helper-adapter.ts';
import { DesktopPluginRegistry } from '../desktop/plugin-registry.ts';
import { createTracktionMidiHost } from '../desktop/tracktion-midi-host.ts';
import { registerTracktionMidiIpc } from '../desktop/tracktion-midi-ipc.ts';
import { deferred } from './helpers/async-test-control.ts';

test('Tracktion MIDI accepts only a document-owned, pathless instrument request', async () => {
	const handlers = new Map<string, (event: unknown, value: unknown) => unknown>();
	const owner = {};
	const calls: unknown[][] = [];
	const destination = { postMessage() {} };
	const binding = registerTracktionMidiIpc({
		handle(channel, run) { handlers.set(channel, run); },
		documentFor(event) { assert.equal(event, owner); return owner; },
		removeHandler(channel) { handlers.delete(channel); }, destination,
	}, {
		async catalog() { return { entries: [] }; },
		async changeInstallation(...args) { calls.push(args); return { entries: [] }; },
		async open(...args) { calls.push(args); throw new Error('Expected instrument refusal'); },
		async authorizeVendorWindow(...args) { calls.push(args); return 'owned-capability'; },
		async close(...args) { calls.push(args); return true; },
		async revokeOwner(retired) { calls.push([retired]); },
	});
	const request = (payload: unknown) => Promise.resolve().then(() => handlers.get(TRACKTION_MIDI_INSTRUMENT)!(owner, payload));
	const instanceId = 'midi-instrument-9e8d7547-1f96-44f3-b2db-93de40d3c9d9';
	const installationId = `i${'a'.repeat(15)}`;
	const open = { kind: 'open', installationId, instanceId, sampleRate: 48_000 };
	await assert.rejects(request({ ...open, path: '/tmp/plugin' }), /unsupported field/u);
	await assert.rejects(request({ ...open, instanceId: 'other-host' }), /MIDI instance/u);
	await assert.rejects(request({ ...open, sampleRate: 1 }), /sample rate/u);
	await assert.rejects(request({ kind: 'allow', installationId, allowed: 'yes' }), /allowance/u);
	await assert.rejects(request({ kind: 'authorize-vendor', instanceId, windowHandleId: '/tmp/window' }), /unsupported field/u);
	assert.deepEqual(await request({ kind: 'catalog' }), { entries: [] });
	assert.deepEqual(await request({ kind: 'allow', installationId, allowed: true }), { entries: [] });
	await assert.rejects(request(open), /Expected instrument refusal/u);
	assert.equal(await request({ kind: 'authorize-vendor', instanceId }), 'owned-capability');
	assert.equal(await request({ kind: 'close', instanceId }), true);
	await binding.revokeOwner(owner);
	assert.deepEqual(calls, [[owner, installationId, true], [owner, destination, installationId, instanceId, 48_000],
		[owner, instanceId], [owner, instanceId], [owner]]);
	binding.dispose();
	assert.equal(handlers.size, 0);
});

test('Tracktion MIDI excludes effects and closes a helper opened during document retirement', async () => {
	const registry = new DesktopPluginRegistry({ isQuarantined: () => false });
	function add(classification: 'instrument' | 'effect') {
		const entry = registry.record({
			format: 'vst3', stableId: classification, bundleStableIds: [classification], name: classification, vendor: 'Test', version: '1',
			platform: 'linux', architecture: 'x64', binaryPath: `/tmp/${classification}.vst3`, binaryBytes: 4096,
			binarySha256: (classification === 'instrument' ? 'a' : 'b').repeat(64), identity: { dev: 1, ino: 2 }, classification,
			topologies: [{ inputChannels: classification === 'instrument' ? 0 : 2, outputChannels: 2 }],
			realtimeSupported: true, offlineSupported: true, reportedLatencyFrames: 0, compatibility: 'compatible', descriptorVersion: 3,
		});
		assert.equal(entry.status, 'recorded');
		if (entry.status !== 'recorded') throw new Error('Expected a registered plug-in.');
		registry.allow(entry.installationId);
		return entry.installationId;
	}
	const instrument = add('instrument'), effect = add('effect');
	const configured = deferred<NativePluginPersistentSession>();
	const launched = deferred<void>();
	const finished = deferred<void>();
	let closed = false; let transferred = false;
	const host = createTracktionMidiHost({
		registry, prepareCatalog: async () => undefined, rebind: async () => true,
		isEnabled: () => true, isFormatActive: () => true, canOpenVendorWindow: () => false, changeInstallation: async () => undefined,
		async openSession(grant, sampleRate, maximumFrames) {
			assert.equal(grant.stableId, 'instrument');
			assert.equal(sampleRate, 48_000);
			assert.equal(maximumFrames, 4096);
			launched.resolve(undefined);
			return configured.promise;
		},
	});
	const owner = {};
	const destination = { postMessage() {} };
	await assert.rejects(host.open(owner, destination, effect, 'effect-attempt', 48_000), /unavailable/u);
	assert.deepEqual((await host.catalog()).entries.map(entry => entry.classification), ['instrument']);
	const pending = host.open(owner, destination, instrument, 'instrument-session', 48_000);
	void pending.catch(() => undefined);
	await launched.promise;
	assert.equal(await host.close({}, 'instrument-session'), false);
	await assert.rejects(host.authorizeVendorWindow({}, 'instrument-session'), /instrument session/iu);
	assert.equal(await host.authorizeVendorWindow(owner, 'instrument-session'), null);
	const retiring = host.revokeOwner(owner);
	configured.resolve({ format: 'vst3', reportedLatencyFrames: 0, closed: finished.promise,
		transferTo() { transferred = true; }, authenticateState() { throw new Error('Not used'); }, vendorWindowCapability() { return ''; },
		async close() { closed = true; finished.resolve(undefined); },
	});
	await assert.rejects(pending, { name: 'AbortError' });
	await retiring;
	assert.equal(transferred, false);
	assert.equal(closed, true);
	await assert.rejects(host.open(owner, destination, instrument, 'another-session', 48_000), { name: 'AbortError' });
	await host.dispose();
});
