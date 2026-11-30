/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { registerTracktionVampIpc, TRACKTION_VAMP_REQUEST, type TracktionVampRuntime } from '../desktop/tracktion-vamp-ipc.ts';

test('Tracktion exposes only admitted Vamp commands against the active document owner', async () => {
	let receive: ((event: unknown, value?: unknown) => unknown) | undefined;
	let owner = {};
	const calls: unknown[] = [];
	const runtime: TracktionVampRuntime = {
		describe: async () => ({ status: 'available' }),
		grant: async () => null, revoke: async () => null, addRoot: async () => null, addStandardRoot: async () => null,
		removeRoot: async () => null, scan: async () => null, cancelScan: () => 0,
		allow: async () => null, select: async () => null,
		list: () => [],
		start: (owned, request) => { calls.push([owned, request]); return 'session'; },
		configure: () => null, pushPcm: () => null, finish: () => null,
		cancel: () => false,
		revokeOwner: async owned => { calls.push(owned); },
	};
	const binding = registerTracktionVampIpc({
		handle(channel, listener) { assert.equal(channel, TRACKTION_VAMP_REQUEST); receive = listener; },
		documentFor: () => owner,
	}, runtime);
	assert.ok(receive);
	await assert.rejects(async () => receive!({}, { kind: 'scan', rootId: 'root', path: '/tmp' }), /unsupported field/u);
	await assert.rejects(async () => receive!({}, { kind: 'allow', installationId: 'vst3', allowed: true }), /Vamp/u);
	const envelope = { stableId: 'vi' + 'a'.repeat(30) };
	const original = owner;
	assert.equal(await receive({}, { kind: 'start', value: envelope }), 'session');
	owner = {};
	await binding.revokeOwner(original);
	assert.equal(await receive({}, { kind: 'start', value: envelope }), 'session');
	assert.deepEqual(calls, [[original, envelope], original, [owner, envelope]]);
});
