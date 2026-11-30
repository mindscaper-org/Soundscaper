/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { ARA_CHANNELS, TRACKTION_ARA_DISCOVERY } from '../src/common/editor/ara-contract.ts';
import { TRACKTION_PLUGIN_FOLDERS } from '../src/common/editor/native-plugin-folders-contract.ts';
import { IPC } from '../desktop/constants.js';
import { registerTracktionAraIpc, type TracktionAraRuntime } from '../desktop/tracktion-ara-ipc.ts';

test('Tracktion ARA admits only the active document and VST3 inventory', async () => {
	const handlers = new Map<string, (event: unknown, value: unknown) => unknown>();
	const owner = {};
	const calls: unknown[][] = [];
	const installationId = 'a'.repeat(32);
	const native: TracktionAraRuntime = {
		async request(activeOwner, channel, value) {
			assert.equal(activeOwner, owner);
			calls.push([channel, value]);
			if (channel === IPC.nativePluginInventory) return { entries: [
				{ format: 'vst3', installations: [{ installationId }] },
				{ format: 'clap', installations: [{ installationId: 'foreign' }] },
			] };
			return true;
		},
		async enableDiscovery() { return true; },
		async revokeOwner(retired) { calls.push([retired]); },
	};
	const binding = registerTracktionAraIpc({
		handle(channel, listener) { handlers.set(channel, listener); }, documentFor: () => owner,
	}, native);
	const discover = (value: unknown) => Promise.resolve().then(() => handlers.get(TRACKTION_ARA_DISCOVERY)!({}, value));
	assert.deepEqual([...handlers.keys()].sort(), [...Object.values(ARA_CHANNELS), TRACKTION_ARA_DISCOVERY].sort());
	assert.deepEqual(await discover({ kind: 'inventory' }), { entries: [{ format: 'vst3', installations: [{ installationId }] }] });
	await assert.rejects(discover({ kind: 'scan', rootId: 'opaque', path: '/tmp' }), /unsupported field/u);
	await assert.rejects(discover({ kind: 'consent', action: 'enable-wine' }), /Invalid ARA consent/u);
	await assert.rejects(discover({ kind: 'allow', installationId: 'foreign', allowed: true }), /VST3/u);
	assert.equal(await discover({ kind: 'scan', rootId: 'opaque' }), true);
	assert.equal(await discover({ kind: 'allow', installationId, allowed: true }), true);
	assert.equal(await handlers.get(ARA_CHANNELS.close)!({}, { sessionId: 'opaque' }), true);
	await binding.revokeOwner(owner);
	assert.deepEqual(calls.slice(-5), [[IPC.nativePluginScan, { format: 'vst3', rootId: 'opaque' }],
		[IPC.nativePluginInventory, undefined], [IPC.nativePluginSetInstallationAllowed, { installationId, allowed: true }],
		[ARA_CHANNELS.close, { sessionId: 'opaque' }], [owner]]);
});

test('Tracktion plug-in folders use scoped discovery and main-owned root identifiers', async () => {
	const handlers = new Map<string, (event: unknown, value: unknown) => unknown>();
	const owner = {};
	const calls: unknown[][] = [];
	const native = {
		async request(activeOwner: object, channel: string, value: unknown) {
			assert.equal(activeOwner, owner);
			calls.push([channel, value]);
			return true;
		},
		async enableDiscovery() { return true; },
		async hasScanRoots() { return true; },
		async setDiscoveryEnabled(enabled: boolean) { calls.push(['enabled', enabled]); return enabled; },
		async revokeOwner() {},
	};
	const binding = registerTracktionAraIpc({
		handle(channel, listener) { handlers.set(channel, listener); }, documentFor: () => owner,
		removeHandler(channel) { handlers.delete(channel); },
	}, native);
	assert.ok(handlers.has(TRACKTION_PLUGIN_FOLDERS));
	const folders = (value: unknown) => Promise.resolve().then(() => handlers.get(TRACKTION_PLUGIN_FOLDERS)!({}, value));
	await assert.rejects(folders({ kind: 'scan', format: 'clap', rootId: '/tmp/effects' }), /identifier/iu);
	await assert.rejects(folders({ kind: 'consent', format: 'fixture', action: 'grant' }), /format/iu);
	await assert.rejects(folders({ kind: 'consent', format: 'clap', action: 'add-custom-root', path: '/tmp' }), /unsupported field/u);
	await assert.rejects(folders({ kind: 'consent', format: 'clap', action: 'enable-wine-vst3' }), /consent/iu);
	await assert.rejects(folders({ kind: 'has-scan-roots', rootId: 'external' }), /unsupported field/u);
	assert.equal(await folders({ kind: 'has-scan-roots' }), true);
	assert.equal(await folders({ kind: 'consent', format: 'clap', action: 'add-custom-root' }), true);
	assert.equal(await folders({ kind: 'scan', format: 'clap', rootId: 'opaque' }), true);
	assert.equal(await folders({ kind: 'scan', format: 'lv2', rootId: 'opaque' }), true);
	assert.equal(await folders({ kind: 'set-enabled', enabled: false }), false);
	assert.deepEqual(calls, [[IPC.nativePluginConsent, { format: 'clap', action: 'add-custom-root' }],
		[IPC.nativePluginScan, { format: 'clap', rootId: 'opaque' }], [IPC.nativePluginScan, { format: 'lv2', rootId: 'opaque' }],
		['enabled', false]]);
	binding.dispose();
	assert.equal(handlers.size, 0);
});
