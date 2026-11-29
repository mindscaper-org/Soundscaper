/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { EngineAudioContext } from '../src/common/editor/engine/public-api.ts';
import { createTracktionWebBridge } from '../src/soundscaper/tracktion-web-bridge.ts';
import { deferred } from './helpers/async-test-control.ts';
import { browserFixture, installGlobals } from './helpers/tracktion-web-dialog-fixture.ts';

class ProjectWorker extends EventTarget {
	readonly requests: string[] = [];
	outputRate?: number;

	postMessage({ id, request }: { id: number; request: { kind: string; sampleRate?: number } }): void {
		const { kind } = request;
		this.requests.push(kind);
		if (kind === 'prepareOutput' && request.sampleRate !== undefined) this.outputRate = request.sampleRate;
		const value = kind === 'create'
			? { revision: 0, sampleRate: 48_000, canUndo: false, canRedo: false, nextOffset: null, tracks: [] }
			: { ready: true, playing: kind === 'play', recording: false, frame: 0 };
		queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: { id, value } })));
	}

	terminate(): void {}
}

test('cancelling a clocked browser start retires the gated output without closing or suspending capture', async (context) => {
	browserFixture(context);
	const worker = new ProjectWorker();
	const bridge = createTracktionWebBridge(() => worker as unknown as Worker);
	const opened = await bridge.request({ kind: 'create', sampleRate: 48_000 });
	assert.ok(opened);
	const entered = deferred<void>();
	const confirmed = deferred<number>();
	const abort = new AbortController();
	let gate: BigInt64Array | undefined;
	let disconnected = false;
	const capture = {
		currentTime: 1, sampleRate: 44_100, state: 'running', destination: {},
		resume: () => Promise.resolve(), audioWorklet: { addModule: () => Promise.resolve() },
		suspend() { assert.fail('The recorder still owns the capture clock'); },
		close() { assert.fail('The recorder still owns the capture context'); },
	};
	class PlaybackNode {
		readonly port = { close() {} };
		constructor(clock: AudioContext, _name: string, options: { processorOptions: { startFrame: SharedArrayBuffer } }) {
			assert.equal(clock, capture);
			gate = new BigInt64Array(options.processorOptions.startFrame);
		}
		connect(): void {}
		disconnect(): void { disconnected = true; }
	}
	installGlobals(context, { AudioWorkletNode: PlaybackNode });
	try {
		const pending = bridge.startOnCaptureClock(opened.sessionId, capture as unknown as EngineAudioContext, async () => {
			entered.resolve();
			return await confirmed.promise;
		}, abort.signal);
		await entered.promise;
		abort.abort();
		await assert.rejects(pending, { name: 'AbortError' });
		assert.deepEqual(worker.requests, ['create', 'prepareOutput', 'play', 'stop']);
		assert.equal(worker.outputRate, capture.sampleRate);
		assert.equal(disconnected, true);
		assert.ok(gate);
		assert.equal(Atomics.load(gate, 0), -1n);
	} finally {
		confirmed.resolve(96_000);
		await bridge.dispose();
	}
});
