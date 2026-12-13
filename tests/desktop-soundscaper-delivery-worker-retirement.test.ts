/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MessageChannel, type MessagePort } from 'node:worker_threads';
import test from 'node:test';

import { SOUNDSCAPER_DELIVERY_WORKER_PORT_CHANNEL } from '../desktop/soundscaper-delivery-main-channels.ts';
import type { SoundscaperDeliveryService } from '../desktop/soundscaper-delivery-service.ts';
import { registerSoundscaperDeliveryWorkerPort } from '../desktop/soundscaper-delivery-worker-port.ts';
import { remainsPending, waitFor } from './helpers/async-test-control.ts';
import { result } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import { authority, deliveryClaimFixture, deliveryDescription } from './helpers/soundscaper-delivery-claim-fixture.ts';

test('worker revocation and disposal join stage retirement already started by a port close', { timeout: 10_000 }, async context => {
	const fixture = await deliveryClaimFixture(context, 0);
	const jobId = fixture.jobs[0];
	const description = deliveryDescription(fixture.grantId);
	const current = authority(description);
	const findJob = () => fixture.service.list({ currentProjectIdentity: current.projectIdentity }).entries.find(entry => entry.jobId === jobId);
	const owner = {};
	const worker = register(fixture.service, owner, jobId, current);
	const first = new MessageChannel();
	let retiredClaimId: string;
	try {
		retiredClaimId = await claim(worker, first);
		fixture.gateAbortReceipt();
		const { writeId } = await request(first.port2, 0, 'write-begin', { fileName: 'master.wav', size: 4 }) as { writeId: string };
		await request(first.port2, 1, 'write-chunk', { writeId, offset: 0, bytes: Uint8Array.of(9, 8, 7, 6) });
		assert.equal(findJob()?.state, 'running');
		assert.equal((await readdir(fixture.privateStagingRoot)).length, 1);
		first.port2.close();
		await fixture.aborting;
		const revoke = worker.registration.revokeOwner(owner);
		const dispose = worker.registration.dispose();
		let waiting: boolean[];
		try {
			assert.equal(findJob()?.state, 'running');
			waiting = await Promise.all([remainsPending(revoke), remainsPending(dispose)]);
		} finally { fixture.releaseAbortReceipt(); }
		await Promise.all([revoke, dispose]);
		const stateAfterClose = findJob()?.state;
		await waitFor(() => findJob()?.state === 'queued', 'the native worker claim to return to the queue');
		assert.deepEqual(waiting, [true, true]);
		assert.equal(stateAfterClose, 'queued');
		assert.equal(findJob()?.attempt, 1);
		assert.deepEqual(findJob()?.reportHistory, []);
		assert.deepEqual(await readdir(fixture.privateStagingRoot), []);
		assert.deepEqual(await readdir(fixture.outputRoot), []);
	} finally {
		fixture.releaseAbortReceipt();
		first.port2.close();
		await worker.registration.dispose();
	}

	const successor = register(fixture.service, {}, jobId, current);
	const second = new MessageChannel();
	try {
		assert.notEqual(await claim(successor, second), retiredClaimId);
		const bytes = Uint8Array.of(1, 2, 3, 4);
		const { writeId } = await request(second.port2, 0, 'write-begin', { fileName: 'master.wav', size: 4 }) as { writeId: string };
		await request(second.port2, 1, 'write-chunk', { writeId, offset: 0, bytes });
		await request(second.port2, 2, 'write-finish', { writeId });
		const expected = result(description);
		await request(second.port2, 3, 'complete', { report: expected.report });
		assert.equal(findJob()?.state, 'completed');
		assert.equal(findJob()?.attempt, 2);
		assert.deepEqual(findJob()?.result, expected);
		assert.deepEqual(new Uint8Array(await readFile(join(fixture.outputRoot, 'master.wav'))), bytes);
	} finally {
		second.port2.close();
		await successor.registration.dispose();
	}
});

function register(service: SoundscaperDeliveryService, owner: object, jobId: string, current: ReturnType<typeof authority>) {
	const listeners = new Map<string, (event: unknown, value?: unknown) => void>();
	const registration = registerSoundscaperDeliveryWorkerPort({
		on: (channel, listener) => { listeners.set(channel, listener); },
		removeListener: channel => { listeners.delete(channel); },
		ownerFor: () => owner, service,
		admitCurrentAuthority: () => current, completionAuthority: () => current,
	});
	const open = (port: MessagePort) => {
		const initialize = listeners.get(SOUNDSCAPER_DELIVERY_WORKER_PORT_CHANNEL);
		assert.ok(initialize);
		initialize({ ports: [port] }, { jobId, currentAuthority: current });
	};
	return { registration, open };
}

async function claim(worker: ReturnType<typeof register>, channel: MessageChannel): Promise<string> {
	const response = receive(channel.port2);
	worker.open(channel.port1);
	const claimed = await response;
	assert.equal(claimed.type, 'claimed');
	const claimId = (claimed.claim as { claimId: unknown }).claimId;
	assert.ok(typeof claimId === 'string');
	return claimId;
}

async function request(port: MessagePort, sequence: number, operation: string, payload: unknown): Promise<unknown> {
	const response = receive(port);
	port.postMessage({ protocolVersion: 1, type: 'request', sequence, operation, payload });
	const received = await response;
	assert.equal(received.type, 'response');
	assert.equal(received.sequence, sequence);
	assert.equal(received.ok, true, String(received.errorCode));
	return received.value;
}

function receive(port: MessagePort): Promise<Record<string, unknown>> {
	return new Promise(resolve => { port.once('message', value => { resolve(value as Record<string, unknown>); }); });
}
