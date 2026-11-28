/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createTracktionWebBridge } from '../src/soundscaper/tracktion-web-bridge.ts';
import { deferred } from './helpers/async-test-control.ts';
import { browserFixture } from './helpers/tracktion-web-dialog-fixture.ts';

type ArchiveMessage = Readonly<{ id: number; request: Readonly<{ kind: string }>; input?: ArrayBuffer }>;

class ArchiveWorker extends EventTarget {
	readonly requests: ArchiveMessage[] = [];
	terminated = false;

	postMessage(message: ArchiveMessage): void {
		assert.equal(this.terminated, false);
		this.requests.push(message);
		const { id } = message;
		const value = { revision: 0, sampleRate: 48_000, canUndo: false, canRedo: false, nextOffset: null, tracks: [] };
		queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: { id, value } })));
	}

	terminate(): void { this.terminated = true; }
}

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
