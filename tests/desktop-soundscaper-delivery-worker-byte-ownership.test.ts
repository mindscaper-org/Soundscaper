/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { MessageChannel, type MessagePort } from 'node:worker_threads';
import { SOUNDSCAPER_DELIVERY_WORKER_PORT_CHANNEL } from '../desktop/soundscaper-delivery-main-channels.ts';
import { registerSoundscaperDeliveryWorkerPort } from '../desktop/soundscaper-delivery-worker-port.ts';
import { result } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import { authority, completeDelivery, deliveryClaimFixture, deliveryDescription } from './helpers/soundscaper-delivery-claim-fixture.ts';

test('ordinary delivery port packets need only their native stage copy', async context => {
	const fixture = await deliveryClaimFixture(context, 0);
	const queued = deliveryDescription(fixture.grantId);
	const currentAuthority = authority(queued);
	const listeners = new Map<string, (event: unknown, value?: unknown) => void>();
	const owner = {};
	const registration = registerSoundscaperDeliveryWorkerPort({
		on: (channel, listener) => { listeners.set(channel, listener); },
		removeListener: channel => { listeners.delete(channel); },
		ownerFor: () => owner, service: fixture.service,
		admitCurrentAuthority: () => currentAuthority, completionAuthority: () => currentAuthority,
	});
	const channel = new MessageChannel();
	try {
		const offer = receive(channel.port2);
		listeners.get(SOUNDSCAPER_DELIVERY_WORKER_PORT_CHANNEL)!({ ports: [channel.port1] }, {
			jobId: fixture.jobs[0], currentAuthority,
		});
		assert.equal((await offer).type, 'claimed');
		const packetBytes = 2 * 1024 * 1024;
		const packets = 4;
		const expected = Uint8Array.from({ length: (packets + 1) * packetBytes }, (_, index) => index % 251);
		const { writeId } = await request(channel.port2, 0, 'write-begin', {
			fileName: 'ownership.wav', size: expected.byteLength,
		}) as { writeId: string };
		const copies = { ordinary: 0, shared: 0 };
		let phase: keyof typeof copies = 'ordinary';
		const from = Uint8Array.from;
		const fromProperty = Object.getOwnPropertyDescriptor(Uint8Array, 'from');
		Object.defineProperty(Uint8Array, 'from', {
			configurable: true, writable: true,
			value: function observedCopy(this: Uint8ArrayConstructor, ...args: unknown[]): unknown {
				if (args[0] instanceof Uint8Array && args[0].byteLength === packetBytes) copies[phase]++;
				return Reflect.apply(from, this, args) as unknown;
			},
		});
		const slice = ArrayBuffer.prototype.slice;
		const bufferCopies = context.mock.method(ArrayBuffer.prototype, 'slice', function (this: ArrayBuffer, start?: number, end?: number): ArrayBuffer {
			if (this.byteLength === packetBytes) copies[phase]++;
			return slice.call(this, start, end);
		});
		try {
			for (let index = 0; index < packets; index++) {
				const offset = index * packetBytes;
				const firstByte = index === 1 ? 8 : 0;
				const backing = new Uint8Array(packetBytes + firstByte * 2).fill(0xa6);
				const bytes = backing.subarray(firstByte, firstByte + packetBytes);
				bytes.set(expected.subarray(offset, offset + packetBytes));
				const pending = request(channel.port2, index + 1, 'write-chunk', {
					writeId, offset, bytes: index === 2 ? backing.buffer : bytes,
				});
				backing.fill(0x55);
				assert.deepEqual(await pending, { nextOffset: offset + packetBytes });
			}
			phase = 'shared';
			const offset = packets * packetBytes;
			const shared = new Uint8Array(new SharedArrayBuffer(packetBytes));
			shared.set(expected.subarray(offset));
			assert.deepEqual(await request(channel.port2, packets + 1, 'write-chunk', { writeId, offset, bytes: shared }),
				{ nextOffset: expected.byteLength });
			shared.fill(0x77);
		} finally {
			bufferCopies.mock.restore();
			if (fromProperty) Object.defineProperty(Uint8Array, 'from', fromProperty);
			else Reflect.deleteProperty(Uint8Array, 'from');
		}
		assert.deepEqual(await request(channel.port2, packets + 2, 'write-finish', { writeId }), { byteLength: expected.byteLength });
		const finished = await request(channel.port2, packets + 3, 'complete', { report: result(queued).report });
		assert.equal((finished as { state: string }).state, 'completed');
		assert.deepEqual(new Uint8Array(await readFile(join(fixture.outputRoot, 'ownership.wav'))), expected);

		const raw = await fixture.claim(fixture.jobs[1]);
		assert.ok(raw);
		const next = await fixture.service.beginWrite({ claimId: raw.claimId, fileName: 'preflight.wav', size: 4 });
		const original = Uint8Array.of(1, 2, 3, 4);
		const write = fixture.service.writeChunk({ writeId: next.writeId, offset: 0, bytes: original });
		original.fill(0);
		assert.deepEqual(await write, { nextOffset: 4 });
		await fixture.service.finishWrite(next.writeId);
		assert.equal((await completeDelivery(fixture.service, raw)).state, 'completed');
		assert.deepEqual(new Uint8Array(await readFile(join(fixture.outputRoot, 'preflight.wav'))), Uint8Array.of(1, 2, 3, 4));
		assert.deepEqual(copies, { ordinary: packets, shared: 2 });
	} finally {
		channel.port2.close();
		await registration.dispose();
	}
});

async function request(port: MessagePort, sequence: number, operation: string, payload: unknown): Promise<unknown> {
	const reply = receive(port);
	port.postMessage({ protocolVersion: 1, type: 'request', sequence, operation, payload });
	const response = await reply;
	assert.equal(response.type, 'response');
	assert.equal(response.sequence, sequence);
	assert.equal(response.ok, true, String(response.errorCode));
	return response.value;
}

function receive(port: MessagePort): Promise<Record<string, unknown>> {
	return new Promise(resolve => port.once('message', (value: Record<string, unknown>) => resolve(value)));
}
