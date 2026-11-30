/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { TracktionHostedAudio, type HostedAudioRuntime } from '../native/soundscaper-tracktion/wasm/tracktion-hosted-audio.ts';
import { TRACKTION_BLOCK_FRAMES, TracktionAudioQueue } from '../src/soundscaper/tracktion-audio-queue.ts';
import { TracktionCaptureQueue } from '../src/soundscaper/tracktion-capture-queue.ts';

test('the output worklet waits for a capture-clock start and consumes from the exact frame within a quantum', async (context) => {
	type Processor = { process(inputs: Float32Array[][], output: Float32Array[][]): void };
	const worklet: { create?: (output: SharedArrayBuffer, startFrame: SharedArrayBuffer) => Processor } = {};
	const globals = {
		registerProcessor: (_name: string, Constructor: new (options: unknown) => Processor) => {
			worklet.create = (output, startFrame) => new Constructor({ processorOptions: { output, startFrame } });
		},
		AudioWorkletProcessor: class {},
		currentFrame: 512,
	};
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { value, configurable: true });
		context.after(() => { Reflect.deleteProperty(globalThis, key); });
	}
	await import('../src/soundscaper/tracktion-audio-worklet.ts');
	assert.ok(worklet.create);
	const queue = new TracktionAudioQueue();
	const gate = new BigInt64Array(new SharedArrayBuffer(BigInt64Array.BYTES_PER_ELEMENT));
	const processor = worklet.create(queue.shared, gate.buffer);
	const left = new Float32Array(128);
	const right = new Float32Array(128);
	const block = Float32Array.from({ length: 256 }, (_ignored, index) => index + 1);
	queue.writeBlock(block);
	Atomics.store(gate, 0, -1n);
	processor.process([], [[left, right]]);
	assert.ok(left.every(value => value === 0));
	Atomics.store(gate, 0, 549n);
	processor.process([], [[left, right]]);
	assert.equal(left[36], 0);
	assert.equal(left[37], 1);
	assert.equal(right[37], 129);
	assert.equal(left[127], 91);
	processor.process([], [[left, right]]);
	assert.equal(left[0], 92);
	assert.equal(left[36], 128);
	assert.equal(left[37], 0);
});

test('hosted playback respects the chosen queue depth and order as the consumer catches up', (context) => {
	context.mock.timers.enable({ apis: ['setInterval'] });
	for (const pipelineFrames of [768, 1536] as const) {
		const queue = new TracktionAudioQueue();
		const address = 4;
		const memory = new Uint8Array(4096);
		const samples = new Float32Array(memory.buffer, address, TRACKTION_BLOCK_FRAMES * 2);
		let block = 0;
		const audio = new TracktionHostedAudio({ HEAPU8: memory, _malloc: () => address, _free: () => undefined,
			_soundscaper_read_playback: () => { samples.fill(++block); return 1; },
		}, { output: queue.shared, pipelineFrames });
		try {
			audio.start();
			const primed = pipelineFrames / TRACKTION_BLOCK_FRAMES;
			assert.equal(block, primed);
			const left = new Float32Array(TRACKTION_BLOCK_FRAMES);
			const right = new Float32Array(TRACKTION_BLOCK_FRAMES);
			for (let sequence = 1; sequence <= 20; ++sequence) {
				queue.read(left, right);
				assert.ok(left.every(value => value === sequence) && right.every(value => value === sequence));
				context.mock.timers.tick(4);
				assert.equal(block, primed + sequence);
			}
		} finally { audio.stop(); }
	}
});

test('hosted playback reserves queue space once per tick and wraps without dropping samples', (context) => {
	context.mock.timers.enable({ apis: ['setInterval'] });
	const available = context.mock.method(TracktionAudioQueue.prototype, 'writableBlocks');
	const queue = new TracktionAudioQueue();
	const memory = new Uint8Array(4096);
	const address = Float32Array.BYTES_PER_ELEMENT;
	const samples = new Float32Array(memory.buffer, address, TRACKTION_BLOCK_FRAMES * 2);
	let rendered = 0;
	const audio = new TracktionHostedAudio({
		HEAPU8: memory,
		_malloc: () => address,
		_free: () => undefined,
		_soundscaper_read_playback: () => {
			rendered += 1;
			samples.fill(rendered, 0, TRACKTION_BLOCK_FRAMES);
			samples.fill(-rendered, TRACKTION_BLOCK_FRAMES);
			return 1;
		},
	}, { output: queue.shared });
	context.after(() => { audio.stop(); });
	audio.start();
	assert.equal(rendered, 16);
	assert.equal(available.mock.callCount(), 1);

	context.mock.timers.tick(4);
	assert.equal(rendered, 16);
	assert.equal(available.mock.callCount(), 2);

	const left = new Float32Array(TRACKTION_BLOCK_FRAMES);
	const right = new Float32Array(TRACKTION_BLOCK_FRAMES);
	queue.read(left, right);
	assert.ok(left.every((sample) => sample === 1));
	assert.ok(right.every((sample) => sample === -1));
	context.mock.timers.tick(4);
	assert.equal(rendered, 17);
	assert.equal(available.mock.callCount(), 3);
	for (let block = 2; block <= 17; block += 1) {
		queue.read(left, right);
		assert.ok(left.every((sample) => sample === block));
		assert.ok(right.every((sample) => sample === -block));
	}
});

for (const tail of [0, 37, TRACKTION_BLOCK_FRAMES]) test(`hosted playback reports completion after draining ${tail} final frames`, (context) => {
	context.mock.timers.enable({ apis: ['setInterval'] });
	const output = new TracktionAudioQueue();
	const memory = new Uint8Array(4096);
	const address = 8;
	const samples = new Float32Array(memory.buffer, address, TRACKTION_BLOCK_FRAMES * 2);
	let callbacks = 0;
	let drained = 0;
	const audio = new TracktionHostedAudio({
		HEAPU8: memory, _malloc: () => address, _free: () => undefined,
		_soundscaper_read_playback: () => {
			callbacks += 1;
			samples.fill(callbacks, 0, TRACKTION_BLOCK_FRAMES);
			samples.fill(-callbacks, TRACKTION_BLOCK_FRAMES);
			return callbacks === 1 ? 1 : -(tail + 1);
		},
	}, { output: output.shared });
	context.after(() => { audio.stop(); });
	audio.start(() => { drained += 1; });
	context.mock.timers.tick(4);
	assert.equal(callbacks, 2);
	assert.equal(drained, 0);
	const left = new Float32Array(TRACKTION_BLOCK_FRAMES);
	const right = new Float32Array(TRACKTION_BLOCK_FRAMES);
	output.read(left, right);
	assert.ok(left.every((sample) => sample === 1));
	assert.ok(right.every((sample) => sample === -1));
	if (tail) {
		context.mock.timers.tick(4);
		assert.equal(drained, 0);
		output.read(left, right);
		assert.ok(left.every((sample, frame) => sample === (frame < tail ? 2 : 0)));
		assert.ok(right.every((sample, frame) => sample === (frame < tail ? -2 : 0)));
	}
	context.mock.timers.tick(20);
	assert.equal(drained, 1);
	assert.equal(callbacks, 2);
});

for (const recording of [false, true]) test(`hosted sample views follow the WASM heap only when it grows (recording: ${recording})`, (context) => {
	context.mock.timers.enable({ apis: ['setInterval'] });
	const original = Float32Array;
	const memory = new WebAssembly.Memory({ initial: 1, maximum: 2, shared: true });
	const firstBuffer = memory.buffer;
	const output = new TracktionAudioQueue();
	const capture = recording ? new TracktionCaptureQueue() : undefined;
	const heapViews: ArrayBufferLike[] = [];
	const captured: number[] = [];
	const address = 8;
	const outputSamples = TRACKTION_BLOCK_FRAMES * 2;
	let signal = 0;
	const runtime: HostedAudioRuntime = {
		HEAPU8: new Uint8Array(firstBuffer),
		_malloc: () => address,
		_free: () => undefined,
		_soundscaper_read_playback: (out, input, frames) => {
			const samples = new original(runtime.HEAPU8.buffer, out, outputSamples);
			samples.fill(signal, 0, TRACKTION_BLOCK_FRAMES);
			samples.fill(-signal, TRACKTION_BLOCK_FRAMES);
			if (input) {
				const mono = new original(runtime.HEAPU8.buffer, input, frames);
				assert.ok(mono.every((value) => value === signal));
				captured.push(mono[0]);
			}
			return 1;
		},
	};
	globalThis.Float32Array = new Proxy(original, {
		construct(target, args, newTarget) {
			if (args[0] === runtime.HEAPU8.buffer) heapViews.push(runtime.HEAPU8.buffer);
			return Reflect.construct(target, args, newTarget);
		},
	});
	context.after(() => { globalThis.Float32Array = original; });
	const audio = new TracktionHostedAudio(runtime, { output: output.shared, capture: capture?.shared });
	context.after(() => { audio.stop(); });
	const size = capture ? TRACKTION_BLOCK_FRAMES : 2048;
	const left = new original(size);
	const right = new original(size);
	for (const [index, value] of [0.125, 0.25, 0.375, 0.5].entries()) {
		if (index === 2) {
			memory.grow(1);
			runtime.HEAPU8 = new Uint8Array(memory.buffer);
		}
		signal = value;
		assert.ok(capture?.write(new original(TRACKTION_BLOCK_FRAMES).fill(value)) ?? true);
		if (index === 0) audio.start();
		else context.mock.timers.tick(4);
		output.read(left, right);
		assert.ok(left.every((sample) => sample === value));
		assert.ok(right.every((sample) => sample === -value));
	}
	assert.deepEqual(captured, recording ? [0.125, 0.25, 0.375, 0.5] : []);
	assert.equal(heapViews.filter((view) => view === firstBuffer).length, recording ? 2 : 1);
	assert.equal(heapViews.filter((view) => view === memory.buffer).length, recording ? 2 : 1);
});
