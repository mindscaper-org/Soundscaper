/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { createTracktionRenderPcmStream } from '../native/soundscaper-tracktion/wasm/tracktion-render-pcm-stream.ts';
import { openTracktionPcmStream, tracktionPcmPacketFrames, tracktionPcmStreamClosed } from '../src/soundscaper/tracktion-pcm-stream.ts';

const packetFrames = tracktionPcmPacketFrames;
const channelSamples = (frames: number, value: number) => new Float32Array(frames).fill(value);

function sampleHeap(left: Float32Array, right: Float32Array) {
	const heap = new Uint8Array(12 + left.byteLength + right.byteLength);
	new Uint32Array(heap.buffer, 4, 2).set([12, 12 + left.byteLength]);
	new Float32Array(heap.buffer, 12, left.length).set(left);
	new Float32Array(heap.buffer, 12 + left.byteLength, right.length).set(right);
	return heap;
}

test('copies bounded Tracktion PCM packets in order, trims preroll and retains a short final packet', async () => {
	const producer = createTracktionRenderPcmStream();
	let acknowledge = () => {};
	const consumed = new Promise<void>(resolve => { acknowledge = resolve; });
	const frameCount = packetFrames + 3;
	const stream = openTracktionPcmStream({ sampleRate: 48_000, channelCount: 1, frameCount, discard: packetFrames - 2 },
		new AbortController().signal, async (endpoint) => {
			await producer.run(9, endpoint, async (): Promise<{ error?: string }> => {
				assert.equal(producer.begin(9, 1, 48_000, frameCount), 0);
				assert.equal(producer.begin(9, 2, 48_000, frameCount), packetFrames);
				assert.ok(producer.publish(sampleHeap(channelSamples(packetFrames, .5), channelSamples(packetFrames, -.5)), 9, 4, packetFrames));
				const status = new Int32Array(endpoint.shared, 0, 1);
				await consumed;
				assert.equal(Atomics.load(status, 0), 0);
				assert.ok(producer.publish(sampleHeap(Float32Array.of(.25, -.25, 0), new Float32Array(3)), 9, 4, 3));
				return {};
			});
		});
	const packets: (readonly Float32Array[])[] = [];
	for await (const channels of stream.chunks) {
		packets.push(channels);
		acknowledge();
	}
	assert.equal(stream.frameCount, 5);
	assert.deepEqual(packets, [[Float32Array.of(.5, .5)], [Float32Array.of(.25, -.25, 0)]]);
});

test('aborting a partially consumed Tracktion PCM stream wakes the renderer and releases the slot', async () => {
	const controller = new AbortController();
	const producer = createTracktionRenderPcmStream();
	let status: Int32Array | undefined;
	const stream = openTracktionPcmStream({ sampleRate: 48_000, channelCount: 2, frameCount: packetFrames * 2, discard: 0 },
		controller.signal, async (endpoint, signal) => {
			await producer.run(1, endpoint, async () => {
				status = new Int32Array(endpoint.shared, 0, 1);
				assert.equal(producer.begin(1, 2, 48_000, packetFrames * 2), packetFrames);
				const heap = sampleHeap(channelSamples(packetFrames, .25), channelSamples(packetFrames, -.25));
				assert.ok(producer.publish(heap, 1, 4, packetFrames));
				await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
				assert.equal(producer.publish(heap, 1, 4, packetFrames), false);
				return { error: 'cancelled' };
			});
		});
	const reader = stream.chunks[Symbol.asyncIterator]();
	const first = await reader.next();
	assert.ok(!first.done);
	assert.equal(first.value[0]?.[0], .25);
	assert.equal(first.value[1]?.[0], -.25);
	controller.abort(new Error('Export cancelled'));
	await assert.rejects(reader.next(), /Export cancelled/u);
	await stream.dispose();
	assert.equal(Atomics.load(status!, 0), tracktionPcmStreamClosed);
});

test('reports a render failure even if all PCM already reached the encoder', async () => {
	const producer = createTracktionRenderPcmStream();
	let acknowledge = () => {};
	const consumed = new Promise<void>(resolve => { acknowledge = resolve; });
	const stream = openTracktionPcmStream({ sampleRate: 48_000, channelCount: 2, frameCount: 1, discard: 0 },
		new AbortController().signal, async (endpoint) => {
			await producer.run(1, endpoint, async (): Promise<{ error?: string }> => {
				assert.equal(producer.begin(1, 2, 48_000, 1), packetFrames);
				assert.ok(producer.publish(sampleHeap(Float32Array.of(.25), Float32Array.of(-.25)), 1, 4, 1));
				const status = new Int32Array(endpoint.shared, 0, 1);
				await consumed;
				assert.equal(Atomics.load(status, 0), 0);
				throw new Error('Tracktion rejected the finished render');
			});
		});
	const reader = stream.chunks[Symbol.asyncIterator]();
	assert.equal((await reader.next()).done, false);
	acknowledge();
	await assert.rejects(reader.next(), /rejected the finished render/u);
});
