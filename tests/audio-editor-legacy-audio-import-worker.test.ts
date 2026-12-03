/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { LARGE_AUDIO_PCM_CHUNK_FRAMES } from '../src/common/editor/large-audio-policy.ts';
import { openLegacyAudioImport } from '../src/common/editor/legacy-audio/legacy-audio-import.ts';
import type { LegacyAudioImportRequest } from '../src/common/editor/legacy-audio/legacy-audio-import-protocol.ts';
import { prepareMeasuredPcmDecoder } from '../src/common/editor/audio-import/measured-pcm-decoder.ts';
import { openBrowserWmaImport } from '../src/common/editor/wma/wma-browser-import.ts';
import { readPcmWorkerInput } from '../src/common/editor/audio-import/pcm-worker-input.ts';

function installWorker(context: TestContext, receive: (request: LegacyAudioImportRequest) => unknown) {
	const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
	let terminations = 0;
	class ImportWorker extends EventTarget {
		postMessage(request: LegacyAudioImportRequest, transfer: Transferable[]): void {
			const response = receive(structuredClone(request, { transfer }));
			if (response) this.dispatchEvent(new MessageEvent('message', { data: response }));
		}
		terminate(): void { terminations++; }
	}
	Object.defineProperty(globalThis, 'Worker', { configurable: true, value: ImportWorker });
	context.after(() => {
		if (descriptor) Object.defineProperty(globalThis, 'Worker', descriptor);
		else Reflect.deleteProperty(globalThis, 'Worker');
	});
	return () => terminations;
}

test('ordinary files reach the worker as Blobs, with exact PCM extent and channel order', async context => {
	const file = new File([Uint8Array.of(1, 2, 3)], 'Voice.g722');
	Object.defineProperty(file, 'arrayBuffer', { value: () => assert.fail('Ordinary files must not be copied on the renderer.') });
	let read = false;
	const terminations = installWorker(context, (request) => {
		if (request.type === 'open') {
			assert.ok(request.input instanceof Blob);
			assert.equal(request.input.size, file.size);
			assert.equal(request.format, 'g722');
			return { type: 'opened', sampleRate: 16_000, channelCount: 2, frameCount: 2 };
		}
		if (read) return { type: 'end' };
		read = true;
		return { type: 'pcm', pcm: Float32Array.of(1, .5, -1, -.5) };
	});
	const session = await openLegacyAudioImport(file, 'g722');
	assert.equal(session.sampleRate, 16_000);
	assert.equal(session.durationSeconds, 2 / 16_000);
	const samples: number[][] = [];
	try {
		for await (const packet of session.samples()) {
			for (let channel = 0; channel < packet.numberOfChannels; channel++) {
				const pcm = new Float32Array(packet.numberOfFrames);
				packet.copyTo(pcm, { format: 'f32-planar', planeIndex: channel });
				samples.push([...pcm]);
			}
		}
		assert.equal(terminations(), 1, 'EOF retires the idle worker without relying on its caller.');
	} finally { session.dispose(); }
	assert.deepEqual(samples, [[1, -1], [.5, -.5]]);
	assert.equal(terminations(), 1);
});

test('invalid ordinary worker packets retire the session with the original protocol error', async context => {
	const terminations = installWorker(context, (request) => request.type === 'open'
		? { type: 'opened', sampleRate: 16_000, channelCount: 1, frameCount: 1 }
		: { type: 'pcm', pcm: Float32Array.of(NaN) });
	const session = await openLegacyAudioImport(new Blob([Uint8Array.of(1)]), 'g722');
	await assert.rejects(session.samples()[Symbol.asyncIterator]().next(), /invalid PCM/u);
	assert.match(String(session.failureSignal?.reason), /invalid PCM/u);
	assert.equal(terminations(), 1);
});

test('returning early retires source ownership and partial reads do not exceed the PCM plane', async context => {
	const terminations = installWorker(context, (request) => request.type === 'open'
		? { type: 'opened', sampleRate: 16_000, channelCount: 2, frameCount: 2 }
		: { type: 'pcm', pcm: Float32Array.of(1, .5, -1, -.5) });
	const session = await openLegacyAudioImport(new Blob([Uint8Array.of(1)]), 'g722');
	const samples = session.samples()[Symbol.asyncIterator]();
	const result = await samples.next();
	if (result.done) assert.fail('Expected a first PCM block.');
	const sample = result.value;
	const destination = new Float32Array(2);
	sample.copyTo(destination, { format: 'f32-planar', planeIndex: 1, frameOffset: 1 });
	assert.deepEqual([...destination], [-.5, 0]);
	assert.throws(() => sample.copyTo(destination, { format: 'f32-planar', planeIndex: 2 }), /PCM plane/u);
	assert.throws(() => sample.copyTo(destination, { format: 'f32-planar', planeIndex: 0, frameOffset: 1, frameCount: 2 }), /PCM plane/u);
	await samples.return?.();
	assert.equal(terminations(), 1);
	assert.equal(session.failureSignal?.aborted, false);
});

test('custom range-backed selection transfers its bytes and cancels an outstanding worker read', async context => {
	class DesktopSelection extends Blob {
		override get size(): number { return 3; }
		override arrayBuffer(): Promise<ArrayBuffer> { return Promise.resolve(Uint8Array.of(1, 2, 3).buffer); }
	}
	const terminations = installWorker(context, (request) => {
		if (request.type === 'read') return undefined;
		assert.ok(request.input instanceof ArrayBuffer);
		assert.deepEqual([...new Uint8Array(request.input)], [1, 2, 3]);
		return { type: 'opened', sampleRate: 16_000, channelCount: 1, frameCount: 2 };
	});
	const abort = new AbortController();
	const session = await openLegacyAudioImport(new DesktopSelection(), 'g722', abort.signal);
	const read = session.samples()[Symbol.asyncIterator]().next();
	const reason = new DOMException('Import cancelled.', 'AbortError');
	abort.abort(reason);
	await assert.rejects(read, error => error === reason);
	assert.equal(session.failureSignal?.reason, reason);
	session.dispose();
	assert.equal(terminations(), 1);
});

test('worker counts decoded frames and batches across codec packet boundaries', async () => {
	const first = new Float32Array((LARGE_AUDIO_PCM_CHUNK_FRAMES - 1) * 2).fill(-.25);
	const end = Float32Array.of(.25, .5, .75, 1);
	let closes = 0;
	const packets = [first, end];
	const decoder = await prepareMeasuredPcmDecoder(() => Promise.resolve({
		sampleRate: 48_000, channelCount: 2, read: () => packets.shift() ?? null, close: () => { closes++; },
	}));
	assert.equal(decoder.frameCount, LARGE_AUDIO_PCM_CHUNK_FRAMES + 1);
	assert.deepEqual([...decoder.read()!.subarray(-4)], [-.25, -.25, .25, .5]);
	assert.deepEqual(decoder.read(), Float32Array.of(.75, 1));
	assert.equal(decoder.read(), null);
	decoder.close();
	assert.equal(closes, 1);
});

test('a full decoded packet keeps its owned buffer through extent measurement', async () => {
	const pcm = new Float32Array(LARGE_AUDIO_PCM_CHUNK_FRAMES).fill(.25);
	let pending = true;
	const decoder = await prepareMeasuredPcmDecoder(() => Promise.resolve({
		sampleRate: 16_000, channelCount: 1,
		read() { if (!pending) return null; pending = false; return pcm; },
		close() {},
	}));
	try { assert.equal(decoder.read(), pcm); }
	finally { decoder.close(); }
});

test('count-only probing avoids packing large PCM and catches inconsistent replay at its boundary', async () => {
	const packetLength = LARGE_AUDIO_PCM_CHUNK_FRAMES;
	const packets = 32 * 1024 * 1024 / Float32Array.BYTES_PER_ELEMENT / packetLength + 2;
	let opens = 0, closes = 0;
	const decoder = await prepareMeasuredPcmDecoder(() => {
		const probe = opens++ === 0;
		let remaining = probe ? packets : 1;
		return Promise.resolve({
			sampleRate: 48_000, channelCount: 1,
			read() {
				if (remaining-- === 0) return null;
				const pcm = new Float32Array(packetLength);
				Object.defineProperty(pcm, 'subarray', { value: () => assert.fail('Full packets must not be copied during measurement.') });
				return pcm;
			},
			close() { closes++; },
		});
	});
	assert.equal(decoder.frameCount, packets * packetLength);
	assert.equal(opens, 2);
	assert.equal(decoder.read()?.length, packetLength);
	assert.throws(() => decoder.read(), /extent/u);
	decoder.close();
	decoder.close();
	assert.equal(closes, 2);
});

test('WMA import transfers a custom source and rejects a replay shorter than its exact extent', async context => {
	class DesktopSelection extends Blob {
		override get size(): number { return 12; }
		override arrayBuffer(): Promise<ArrayBuffer> { return Promise.resolve(new ArrayBuffer(12)); }
	}
	let reads = 0;
	const terminations = installWorker(context, (request) => {
		if (request.type === 'open') {
			assert.ok(request.input instanceof ArrayBuffer);
			assert.equal(request.input.byteLength, 12);
			return { type: 'opened', sampleRate: 16_000, channelCount: 1, frameCount: 3 };
		}
		return reads++ ? { type: 'end' } : { type: 'pcm', pcm: Float32Array.of(.125, -.125) };
	});
	const session = await openBrowserWmaImport(new DesktopSelection());
	const samples = session.samples()[Symbol.asyncIterator]();
	assert.equal((await samples.next()).done, false);
	await assert.rejects(samples.next(), /invalid PCM/u);
	assert.equal(terminations(), 1);
});

test('worker rejects a duplicate opened response before handing out a session', async context => {
	const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
	let terminated = 0;
	class DoubleReply extends EventTarget {
		postMessage(): void {
			const data = { type: 'opened', sampleRate: 16_000, channelCount: 1, frameCount: 2 };
			this.dispatchEvent(new MessageEvent('message', { data }));
			this.dispatchEvent(new MessageEvent('message', { data }));
		}
		terminate(): void { terminated += 1; }
	}
	Object.defineProperty(globalThis, 'Worker', { configurable: true, value: DoubleReply });
	context.after(() => {
		if (descriptor) Object.defineProperty(globalThis, 'Worker', descriptor);
		else Reflect.deleteProperty(globalThis, 'Worker');
	});
	await assert.rejects(openLegacyAudioImport(new Blob([Uint8Array.of(1)]), 'g722'), /without a request/u);
	assert.equal(terminated, 1);
});

test('Blob-backed worker reads reuse a bounded window and validate addresses', context => {
	const bytes = Uint8Array.from({ length: 270_000 }, (_, offset) => offset % 251);
	const ranges = new WeakMap<Blob, ArrayBuffer>();
	const calls: number[] = [];
	class SynchronousFileView extends Blob {
		override slice(start = 0, end = this.size): Blob {
			const chunk = super.slice(start, end);
			ranges.set(chunk, bytes.slice(start, end).buffer);
			calls.push(end - start);
			return chunk;
		}
	}
	class TestReader { readAsArrayBuffer(blob: Blob): ArrayBuffer { return ranges.get(blob)!; } }
	const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'FileReaderSync');
	Object.defineProperty(globalThis, 'FileReaderSync', { configurable: true, value: TestReader });
	context.after(() => {
		if (descriptor) Object.defineProperty(globalThis, 'FileReaderSync', descriptor);
		else Reflect.deleteProperty(globalThis, 'FileReaderSync');
	});
	const file = readPcmWorkerInput(new SynchronousFileView([bytes]));
	assert.deepEqual(file.read(0, 20), bytes.subarray(0, 20));
	assert.deepEqual(file.read(200, 30), bytes.subarray(200, 230));
	assert.deepEqual(file.read(269_900, 100), bytes.subarray(269_900));
	assert.deepEqual(calls, [256 * 1024, 100]);
	assert.throws(() => file.read(-1, 1), /invalid range/u);
	assert.throws(() => file.read(269_900, 101), /invalid range/u);
});
