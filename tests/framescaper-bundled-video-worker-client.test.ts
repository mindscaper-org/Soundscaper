/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createBundledVideoWorkerClient, type BundledVideoWorkerPort } from '../src/common/editor/wmv/wmv-worker-client.ts';
import { createLegacyVideoEditingFile } from '../src/common/editor/wmv/legacy-video-import.ts';

class TestWorker extends EventTarget implements BundledVideoWorkerPort {
	terminated = 0;
	requests: { message: unknown; transferred: readonly Transferable[] }[] = [];

	postMessage(message: unknown, transferred: Transferable[]) {
		this.requests.push({ message, transferred });
	}

	terminate() { this.terminated++; }

	receive(result: unknown, id = this.requests.length) {
		this.dispatchEvent(new MessageEvent('message', { data: { id, result } }));
	}
}

test('a malformed worker reply rejects its pending request and retires the worker', async () => {
	const worker = new TestWorker();
	const client = createBundledVideoWorkerClient(new AbortController().signal, { spawn: () => worker });
	const pending = client.send({ type: 'finish' });
	worker.receive(null);
	await assert.rejects(pending, /invalid response/i);
	assert.equal(worker.terminated, 1);
});

test('worker replies have to match the pending operation and its transfer extent', async () => {
	for (const badReply of [
		{ type: 'opened' },
		{ type: 'video-packet', bytes: new Uint8Array(8), input: new Uint8Array(63) },
		{ type: 'video-packet', bytes: new Uint8Array(8), input: new Uint8Array(65).subarray(1) },
		{ type: 'video-packet', bytes: new Uint8Array(8 * 1024 * 1024 + 1), input: new Uint8Array(64) },
	]) {
		const worker = new TestWorker();
		const client = createBundledVideoWorkerClient(new AbortController().signal, { spawn: () => worker });
		const pending = client.send({ type: 'video', input: new Uint8Array(64) });
		worker.receive(badReply);
		await assert.rejects(pending, /invalid response/i);
		assert.equal(worker.terminated, 1);
	}
});

test('workers never transfer a subarray’s unrelated backing bytes', async () => {
	const worker = new TestWorker();
	const client = createBundledVideoWorkerClient(new AbortController().signal, { spawn: () => worker });
	const input = Uint8Array.of(9, 1, 2, 8).subarray(1, 3);
	const pending = client.send({ type: 'audio', input });
	const request = worker.requests[0]!;
	assert.deepEqual(new Uint8Array(request.transferred[0] as ArrayBuffer), Uint8Array.of(1, 2));
	worker.receive({ type: 'audio-packet', bytes: new Uint8Array(0) });
	assert.equal((await pending).type, 'audio-packet');
	client.dispose();
});

test('a late reply cannot settle a later request of the same kind', async () => {
	const worker = new TestWorker();
	const client = createBundledVideoWorkerClient(new AbortController().signal, { spawn: () => worker });
	const first = client.send({ type: 'audio', input: new Uint8Array(8) });
	const reply = { type: 'audio-packet', bytes: new Uint8Array(0) };
	worker.receive(reply);
	await first;
	const second = client.send({ type: 'audio', input: new Uint8Array(8) });
	worker.receive(reply, 1);
	await assert.rejects(second, /invalid response/i);
	assert.equal(worker.terminated, 1);
});

test('a silent worker settles its request even when the caller supplied no deadline', async () => {
	const worker = new TestWorker();
	const client = createBundledVideoWorkerClient(new AbortController().signal, { spawn: () => worker, requestTimeoutMs: 1 });
	await assert.rejects(client.send({ type: 'finish' }), error => error instanceof DOMException && error.name === 'TimeoutError');
	assert.equal(worker.terminated, 1);
});

test('abort stops a pending request and prevents another worker operation', async () => {
	const worker = new TestWorker();
	const controller = new AbortController();
	const client = createBundledVideoWorkerClient(controller.signal, { spawn: () => worker });
	const pending = client.send({ type: 'finish' });
	const reason = new Error('test cancellation');
	controller.abort(reason);
	await assert.rejects(pending, error => error === reason);
	await assert.rejects(client.send({ type: 'finish' }), error => error === reason);
	assert.equal(worker.requests.length, 1);
	assert.equal(worker.terminated, 1);
});

test('import releases the codec worker before verifying the returned editing video', async context => {
	let receiverReads = 0;
	let terminations = 0;
	class EditingCopy extends Blob {
		override slice(start = 0, end = this.size): Blob {
			receiverReads++;
			assert.equal(terminations, 1);
			return super.slice(start, end);
		}
	}
	class IngestWorker extends EventTarget {
		postMessage({ id }: { id: number }): void {
			const editingCopy = new EditingCopy([new Uint8Array(100)], { type: 'video/webm' });
			this.dispatchEvent(new MessageEvent('message', { data: { id, result: { type: 'ingested', editingCopy } } }));
		}
		terminate() { terminations++; }
	}
	const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
	Object.defineProperty(globalThis, 'Worker', { configurable: true, value: IngestWorker });
	context.after(() => {
		if (descriptor) Object.defineProperty(globalThis, 'Worker', descriptor);
		else Reflect.deleteProperty(globalThis, 'Worker');
	});
	await assert.rejects(createLegacyVideoEditingFile(
		new File([Uint8Array.of(1)], 'original.mpg'), new AbortController().signal, true,
	), /format|video/iu);
	assert.ok(receiverReads > 0);
	assert.equal(terminations, 1);
});
