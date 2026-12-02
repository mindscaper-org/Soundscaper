/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { executeTimelineSpectrogramWorkerRequest, type TimelineSpectrogramWorkerTile } from '../src/common/editor/timeline-spectrogram-worker-runtime.ts';
import { createSpectrogramSampleViews } from '../src/common/editor/spectrogram-sample-view.ts';
import { pffftSpectrogramBandEnergies, preparePffftSpectrogram } from '../src/common/editor/pffft-spectrogram.js';
import { analyzeTimelineSpectrogramTileInWorker } from '../src/common/editor/timeline-spectrogram-worker-client.ts';
import type { OneShotWorkerPort } from '../src/common/editor/one-shot-worker-task.ts';

void test('timeline spectrum worker preserves exact spectral columns and FFT context', async () => {
	const channel = Float32Array.from({ length: 4_000 }, (_, index) => Math.sin(index / 8));
	const request: TimelineSpectrogramWorkerTile = { channels: [channel], clip: { timelineStartFrame: 0, sourceStartFrame: 0,
		durationFrames: 4_000, waveformStartFrame: 500, waveformEndFrame: 3_000, gain: 0.7, inverted: true,
		fadeInFrames: 300, fadeOutFrames: 400, reversed: true }, project: null, sourceFrameOffset: 0, frameCount: 2_000,
		offset: -200, width: 37.5, options: { fftWindowSize: 512, frequencyBands: 16, windowType: 'hann', pixelSkip: 1, pixelStart: 3, pixelEnd: 25 } };
	await preparePffftSpectrogram(512);
	const view = createSpectrogramSampleViews(request.channels, request.clip, { project: null, sourceFrameOffset: 0 })[0]!;
	const expected = pffftSpectrogramBandEnergies({ length: request.frameCount, sampleAt: (index: number) => view.sampleAt(index - request.offset) }, request.width, request.options);
	const result = await executeTimelineSpectrogramWorkerRequest({ ...request, type: 'timeline-spectrogram/v1', requestId: 'fixture' });
	assert.equal(result.type, 'result');
	assert.ok('result' in result); assert.deepEqual(result.result, [expected]);
});

void test('timeline spectrum worker borrows cached PCM and terminates at cancellation', async () => {
	const channel = new Float32Array(100);
	const listeners = new Map<string, (event: { data?: unknown }) => void>();
	let sent: Record<string, unknown> | null = null;
	let transfers: readonly Transferable[] | undefined;
	let terminations = 0;
	const worker: OneShotWorkerPort = { addEventListener: (type, listener) => { listeners.set(type, listener); },
		removeEventListener: type => { listeners.delete(type); }, postMessage: (value, transfer) => { sent = value as Record<string, unknown>; transfers = transfer; },
		terminate: () => { terminations += 1; } };
	const abort = new AbortController();
	const pending = analyzeTimelineSpectrogramTileInWorker({ channels: [channel], clip: { timelineStartFrame: 0,
		sourceStartFrame: 0, durationFrames: 100, waveformStartFrame: 0, waveformEndFrame: 100 }, project: null,
		sourceFrameOffset: 0, frameCount: 100, offset: 0, width: 10, options: { fftWindowSize: 32, pixelSkip: 1, pixelStart: 0, pixelEnd: 10 } },
	{ signal: abort.signal, workerFactory: () => worker });
	assert.ok(sent); const copy = (sent as Record<string, unknown>).channels as Float32Array[];
	assert.notEqual(copy[0]!.buffer, channel.buffer);
	assert.equal(transfers?.[0], copy[0]!.buffer);
	assert.equal(channel.byteLength, 400);
	abort.abort(); await assert.rejects(pending);
	assert.equal(terminations, 1); assert.equal(listeners.size, 0);
});

void test('timeline spectrum workers reuse completed ports while keeping overlapping tiles and stale responses isolated', async (context) => {
	const workers = installWorkers(context);
	const first = analyzeTimelineSpectrogramTileInWorker(tileRequest);
	const second = analyzeTimelineSpectrogramTileInWorker(tileRequest);
	assert.equal(workers.length, 2);
	const [left, right] = workers;
	assert.ok(left && right);
	left.reply(left.requestIds[0], [[[1]]]);
	assert.deepEqual(await first, [[[1]]]);
	assert.equal(left.terminations, 0);

	const third = analyzeTimelineSpectrogramTileInWorker(tileRequest);
	assert.equal(workers.length, 2);
	left.reply(left.requestIds[0], [[[9]]]);
	const pending = Symbol();
	assert.equal(await Promise.race([third, Promise.resolve(pending)]), pending);
	left.reply(left.requestIds[1], [[[3]]]);
	right.reply(right.requestIds[0], [[[2]]]);
	assert.deepEqual(await Promise.all([second, third]), [[[[2]]], [[[3]]]]);
	assert.equal(left.terminations + right.terminations, 0);

	context.mock.timers.tick(10_000);
	assert.equal(left.terminations, 1);
	assert.equal(right.terminations, 1);
	assert.equal(left.listenerCount + right.listenerCount, 0);
});

void test('timeline spectrum workers replace cancelled and failed ports', async (context) => {
	const workers = installWorkers(context);
	const warmup = analyzeTimelineSpectrogramTileInWorker(tileRequest);
	const [first] = workers;
	assert.ok(first);
	first.reply(first.requestIds[0], [[[1]]]);
	await warmup;

	const abort = new AbortController();
	const cancelled = analyzeTimelineSpectrogramTileInWorker(tileRequest, { signal: abort.signal });
	assert.equal(workers.length, 1);
	abort.abort();
	await assert.rejects(cancelled, { name: 'AbortError' });
	assert.equal(first.terminations, 1);
	assert.equal(first.listenerCount, 0);

	const succeeding = analyzeTimelineSpectrogramTileInWorker(tileRequest);
	const replacement = workers[1];
	assert.ok(replacement);
	replacement.reply(replacement.requestIds[0], [[[2]]]);
	assert.deepEqual(await succeeding, [[[2]]]);
	replacement.emit('error', { message: 'Idle worker failed' });
	assert.equal(replacement.terminations, 1);
	assert.equal(replacement.listenerCount, 0);

	const failing = analyzeTimelineSpectrogramTileInWorker(tileRequest);
	const third = workers[2];
	assert.ok(third);
	third.emit('messageerror', {});
	await assert.rejects(failing, /Unreadable worker response/);
	assert.equal(third.terminations, 1);
	assert.equal(third.listenerCount, 0);
});

const tileRequest: TimelineSpectrogramWorkerTile = {
	channels: [new Float32Array(100)],
	clip: { timelineStartFrame: 0, sourceStartFrame: 0, durationFrames: 100, waveformStartFrame: 0, waveformEndFrame: 100 },
	project: null, sourceFrameOffset: 0, frameCount: 100, offset: 0, width: 10,
	options: { fftWindowSize: 32, pixelSkip: 1, pixelStart: 0, pixelEnd: 10 },
};

type EventType = Parameters<OneShotWorkerPort['addEventListener']>[0];
type Listener = Parameters<OneShotWorkerPort['addEventListener']>[1];

class TestSpectrumWorker implements OneShotWorkerPort {
	readonly requestIds: string[] = [];
	private readonly listeners = new Map<EventType, Set<Listener>>();
	terminations = 0;

	get listenerCount() {
		return [...this.listeners.values()].reduce((sum, listeners) => sum + listeners.size, 0);
	}

	addEventListener(type: EventType, listener: Listener) {
		let listeners = this.listeners.get(type);
		if (!listeners) this.listeners.set(type, listeners = new Set());
		listeners.add(listener);
	}

	removeEventListener(type: EventType, listener: Listener) {
		this.listeners.get(type)?.delete(listener);
	}

	postMessage(message: unknown) {
		assert.ok(message && typeof message === 'object' && 'requestId' in message);
		assert.ok(typeof message.requestId === 'string');
		this.requestIds.push(message.requestId);
	}

	terminate() {
		this.terminations += 1;
	}

	reply(requestId: string | undefined, result: number[][][]) {
		assert.ok(requestId);
		this.emit('message', { data: { requestId, result, type: 'result' } });
	}

	emit(type: EventType, event: Parameters<Listener>[0]) {
		for (const listener of [...this.listeners.get(type) ?? []]) listener(event);
	}
}

function installWorkers(context: TestContext): TestSpectrumWorker[] {
	context.mock.timers.enable({ apis: ['setTimeout'] });
	const workers: TestSpectrumWorker[] = [];
	const workerDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
	Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class extends TestSpectrumWorker {
		constructor() {
			super();
			workers.push(this);
		}
	} });
	context.after(() => {
		if (workerDescriptor) Object.defineProperty(globalThis, 'Worker', workerDescriptor);
		else Reflect.deleteProperty(globalThis, 'Worker');
	});
	return workers;
}
