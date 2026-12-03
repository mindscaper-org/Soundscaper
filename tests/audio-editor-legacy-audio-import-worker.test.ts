/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { LARGE_AUDIO_PCM_CHUNK_FRAMES } from '../src/common/editor/large-audio-policy.ts';
import { openLegacyAudioImport } from '../src/common/editor/legacy-audio/legacy-audio-import.ts';
import type { LegacyAudioImportRequest, LegacyAudioImportResponse } from '../src/common/editor/legacy-audio/legacy-audio-import-protocol.ts';
import { prepareLegacyAudioImportDecoder } from '../src/common/editor/legacy-audio/legacy-audio-import-decoder.ts';

function installWorker(context: TestContext, receive: (request: LegacyAudioImportRequest) => LegacyAudioImportResponse | undefined) {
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
	} finally { session.dispose(); }
	assert.deepEqual(samples, [[1, -1], [.5, -.5]]);
	assert.equal(terminations(), 1);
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
	const decoder = await prepareLegacyAudioImportDecoder(() => Promise.resolve({
		sampleRate: 48_000, channelCount: 2, read: () => packets.shift() ?? null, close: () => { closes++; },
	}));
	assert.equal(decoder.frameCount, LARGE_AUDIO_PCM_CHUNK_FRAMES + 1);
	assert.deepEqual([...decoder.read()!.subarray(-4)], [-.25, -.25, .25, .5]);
	assert.deepEqual(decoder.read(), Float32Array.of(.75, 1));
	assert.equal(decoder.read(), null);
	decoder.close();
	assert.equal(closes, 1);
});
