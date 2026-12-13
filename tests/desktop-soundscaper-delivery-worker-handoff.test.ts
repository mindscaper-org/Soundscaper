/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MessageChannel, type MessagePort } from 'node:worker_threads';
import test from 'node:test';

import { SOUNDSCAPER_DELIVERY_WORKER_PORT_CHANNEL } from '../desktop/soundscaper-delivery-main-channels.ts';
import { registerSoundscaperDeliveryWorkerPort } from '../desktop/soundscaper-delivery-worker-port.ts';
import { result } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import { authority, deliveryClaimFixture, deliveryDescription } from './helpers/soundscaper-delivery-claim-fixture.ts';

test('a failed worker handoff releases its persisted delivery before another renderer retries', { timeout: 10_000 }, async context => {
	const { service, jobs: [jobId], grantId, outputRoot } = await deliveryClaimFixture(context, 0);
	const description = deliveryDescription(grantId);
	const current = authority(description);
	const listeners = new Map<string, (event: unknown, value?: unknown) => void>();
	const registration = registerSoundscaperDeliveryWorkerPort({
		on: (channel, listener) => { listeners.set(channel, listener); },
		removeListener: channel => { listeners.delete(channel); },
		ownerFor: event => (event as { owner: object }).owner, service,
		admitCurrentAuthority: () => current, completionAuthority: () => current,
	});
	const open = (port: MessagePort) => listeners.get(SOUNDSCAPER_DELIVERY_WORKER_PORT_CHANNEL)!(
		{ owner: {}, ports: [port] }, { jobId, currentAuthority: current },
	);
	const findJob = () => service.list({ currentProjectIdentity: current.projectIdentity }).entries.find(entry => entry.jobId === jobId);
	const abandoned = new MessageChannel();
	const successor = new MessageChannel();
	try {
		const on = abandoned.port1.on.bind(abandoned.port1);
		context.mock.method(abandoned.port1, 'on', (event: string, listener: (...args: unknown[]) => void) => (
			event === 'close' ? abandoned.port1 : on(event, listener)
		));
		const postMessage = abandoned.port1.postMessage.bind(abandoned.port1);
		let failedClaimId: string | undefined;
		context.mock.method(abandoned.port1, 'postMessage', (value: unknown) => {
			const message = value as { type: string; claim?: { claimId: string } };
			if (message.type === 'claimed') {
				assert.equal(findJob()?.state, 'running');
				failedClaimId = message.claim?.claimId;
				throw new DOMException('The worker disconnected during the claim reply.', 'DataCloneError');
			}
			postMessage(value);
		});
		const refused = receive(abandoned.port2);
		open(abandoned.port1);
		assert.deepEqual(await refused, { protocolVersion: 1, type: 'closed', code: 'claim-refused' });
	const retiredClaimId = failedClaimId;
	assert.ok(retiredClaimId, 'the abandoned reply carried a running claim ID');
		assert.equal(findJob()?.state, 'queued');
		assert.equal(findJob()?.attempt, 1);
		assert.deepEqual(findJob()?.reportHistory, []);
	assert.throws(() => service.updateProgress(retiredClaimId, 0.125), /claim is stale or unknown/u);

		const opened = receive(successor.port2);
		open(successor.port1);
		const claim = await opened;
		assert.equal(claim.type, 'claimed');
	assert.notEqual((claim.claim as { claimId: string }).claimId, retiredClaimId);
		const fileName = 'master.wav';
		const bytes = Uint8Array.of(1, 2, 3, 4);
		const { writeId } = await request(successor.port2, 0, 'write-begin', { fileName, size: bytes.byteLength }) as { writeId: string };
		assert.deepEqual(await request(successor.port2, 1, 'write-chunk', { writeId, offset: 0, bytes }), { nextOffset: 4 });
		assert.deepEqual(await request(successor.port2, 2, 'write-finish', { writeId }), { byteLength: 4 });
		const expected = result(description);
		await request(successor.port2, 3, 'complete', { report: expected.report });
		assert.equal(findJob()?.attempt, 2);
		assert.equal(findJob()?.state, 'completed');
		assert.deepEqual(findJob()?.result, expected);
		assert.deepEqual(new Uint8Array(await readFile(join(outputRoot, fileName))), bytes);
	} finally {
		abandoned.port2.close();
		successor.port2.close();
		await registration.dispose();
	}
});

function receive(port: MessagePort): Promise<Record<string, unknown>> {
	return new Promise(resolve => { port.once('message', value => { resolve(value as Record<string, unknown>); }); });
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
