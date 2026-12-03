/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { AudioEncodeStreamRequest, AudioEncodeStreamResponse, AudioEncodeStreamWorkerPort } from '../src/common/editor/browser-audio-encode-stream-client.ts';
import { openBrowserAudioEncodeStreamSession } from '../src/common/editor/browser-audio-encode-stream-client.ts';

const request = {
	format: 'g711-alaw', sampleRate: 8_000, channelCount: 1, frameCount: 2, settings: { bitrateKbps: 64 },
} as const;

class FixtureWorker implements AudioEncodeStreamWorkerPort {
	readonly operations: string[] = [];
	terminations = 0;
	private onMessage: ((event: MessageEvent<AudioEncodeStreamResponse>) => void) | undefined;
	constructor(private readonly respond: (message: AudioEncodeStreamRequest) => AudioEncodeStreamResponse = validResponse) {}
	addEventListener(...[type, listener]:
		| [type: 'message', listener: (event: MessageEvent<AudioEncodeStreamResponse>) => void]
		| [type: 'error' | 'messageerror', listener: (event: Event) => void]
	): void {
		if (type === 'message') this.onMessage = listener;
	}
	postMessage(message: AudioEncodeStreamRequest) {
		this.operations.push(message.operation);
		this.onMessage?.(new MessageEvent('message', { data: this.respond(message) }));
	}
	terminate(): void { this.terminations++; }
}

function validResponse({ id }: AudioEncodeStreamRequest): AudioEncodeStreamResponse {
	return { id, status: 'ok', bytes: new ArrayBuffer(0) };
}

test('declared PCM extent gates writes and finish before reaching the worker', async () => {
	const worker = new FixtureWorker();
	const session = await openBrowserAudioEncodeStreamSession(request, { createWorker: () => worker });
	try {
		await assert.rejects(() => session.write(new Uint8Array(12), 3), /geometry/u);
		await session.write(new Uint8Array(4), 1);
		await assert.rejects(() => session.finish(), /frame count/u);
		await session.write(new Uint8Array(4), 1);
		const result = await session.finish();
		assert.equal(result.bytes.length, 0);
		assert.equal(worker.terminations, 1);
		await assert.rejects(() => session.finish(), /closed/u);
		assert.deepEqual(worker.operations, ['open', 'write', 'write', 'finish']);
	} finally { session.close(); }
});

test('rejects encoding output attached to an open acknowledgement', async () => {
	const worker = new FixtureWorker(({ id }) => ({ id, status: 'ok', bytes: new ArrayBuffer(1) }));
	await assert.rejects(
		() => openBrowserAudioEncodeStreamSession(request, { createWorker: () => worker }),
		/malformed output/u,
	);
	assert.equal(worker.terminations, 1);
});

test('rejects a prefix patch attached to an intermediate packet', async () => {
	const worker = new FixtureWorker(message => message.operation === 'write'
		? { ...validResponse(message), status: 'ok', bytes: new ArrayBuffer(1), prefixPatch: new ArrayBuffer(1) }
		: validResponse(message));
	const session = await openBrowserAudioEncodeStreamSession(request, { createWorker: () => worker });
	await assert.rejects(() => session.write(new Uint8Array(4), 1), /malformed output/u);
	assert.equal(worker.terminations, 1);
});

test('invalid stream geometry never launches a worker', async () => {
	let launches = 0;
	await assert.rejects(() => openBrowserAudioEncodeStreamSession({ ...request, frameCount: 0 }, {
		createWorker() { launches++; return new FixtureWorker(); },
	}), /geometry/u);
	assert.equal(launches, 0);
});
