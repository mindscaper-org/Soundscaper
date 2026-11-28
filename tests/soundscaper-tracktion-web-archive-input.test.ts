/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createTracktionWebBridge } from '../src/soundscaper/tracktion-web-bridge.ts';
import { deferred } from './helpers/async-test-control.ts';
import { browserFixture } from './helpers/tracktion-web-dialog-fixture.ts';

type ArchiveMessage = Readonly<{ id: number; request: Readonly<{ kind: string }>; input?: ArrayBuffer | Blob }>;

class ArchiveWorker extends EventTarget {
	readonly requests: ArchiveMessage[] = [];
	readonly cancellations: number[] = [];
	automaticReply = true;
	terminated = false;

	postMessage(message: ArchiveMessage | Readonly<{ cancelPlaybackArchive: number }>): void {
		assert.equal(this.terminated, false);
		if ('cancelPlaybackArchive' in message) {
			this.cancellations.push(message.cancelPlaybackArchive);
			return;
		}
		this.requests.push(message);
		if (!this.automaticReply) return;
		const { id } = message;
		const value = { revision: 0, sampleRate: 48_000, canUndo: false, canRedo: false, nextOffset: null, tracks: [] };
		queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: { id, value } })));
	}

	terminate(): void { this.terminated = true; }
}

test('playback passes the archive as a Blob without materializing it in the editor', async (context) => {
	browserFixture(context);
	const archive = new Blob(['Test archive']);
	context.mock.method(archive, 'arrayBuffer', () => assert.fail('The editor must retain the archive as a Blob'));
	const worker = new ArchiveWorker();
	const bridge = createTracktionWebBridge(() => worker as unknown as Worker);
	await bridge.openPlaybackArchive(archive, { playbackRate: 1.25 });
	assert.deepEqual(worker.requests.map(({ request, input }) => [request.kind, input]), [['openPlaybackArchive', archive]]);
	await bridge.dispose();
});

test('playback cancellation waits for worker cleanup before releasing the archive', async (context) => {
	browserFixture(context);
	const worker = new ArchiveWorker();
	worker.automaticReply = false;
	const bridge = createTracktionWebBridge(() => worker as unknown as Worker);
	const controller = new AbortController();
	const opening = bridge.openPlaybackArchive(new Blob(['Test archive']), undefined, controller.signal);
	const rejected = assert.rejects(opening, { name: 'AbortError' });
	const [request] = worker.requests;
	assert.ok(request);
	controller.abort();
	assert.deepEqual(worker.cancellations, [request.id]);
	const unresolved = Symbol();
	assert.equal(await Promise.race([opening, Promise.resolve(unresolved)]), unresolved);
	worker.dispatchEvent(new MessageEvent('message', { data: { id: request.id, error: 'host', detail: 'Canceled' } }));
	await rejected;
	assert.equal(worker.terminated, false);
	await bridge.dispose();
});

for (const fails of [false, true]) test(`archive reads overlap browser engine startup (startup fails: ${fails})`, async (context) => {
	const { window } = browserFixture(context);
	const reading = deferred<void>();
	const body = deferred<ArrayBuffer>();
	const bytes = Uint8Array.of(1, 2, 3).buffer;
	const file = new File([bytes], 'Review.zip', { type: 'application/zip' });
	context.mock.method(file, 'arrayBuffer', () => {
		reading.resolve();
		return body.promise;
	});
	context.mock.method(window.HTMLInputElement.prototype, 'click', function (this: HTMLInputElement): void {
		Object.defineProperty(this, 'files', { value: [file] });
		this.dispatchEvent(new window.Event('change'));
	});
	const workers: ArchiveWorker[] = [];
	const bridge = createTracktionWebBridge(() => {
		const worker = new ArchiveWorker();
		workers.push(worker);
		return worker as unknown as Worker;
	});
	assert.ok(bridge.openArchive);
	const opening = bridge.openArchive();
	try {
		await reading.promise;
		assert.equal(workers.length, 1);
		const [first] = workers;
		assert.ok(first);
		assert.deepEqual(first.requests, []);
		if (fails) {
			const refused = assert.rejects(opening, /The core was unavailable/u);
			first.dispatchEvent(new MessageEvent('message', { data: { fatal: 'The core was unavailable' } }));
			await refused;
			assert.equal(first.terminated, true);
		}
		body.resolve(bytes);
		const opened = fails ? await bridge.openArchive() : await opening;
		assert.equal(opened?.name, 'Review');
		assert.equal(workers.length, fails ? 2 : 1);
		const live = workers.at(-1);
		assert.ok(live);
		assert.deepEqual(live.requests.map(({ request, input }) => [request.kind, input]), [['openArchive', bytes]]);
		if (fails) assert.deepEqual(first.requests, []);
	} finally {
		body.resolve(bytes);
		await opening.catch(() => undefined);
	}
});
