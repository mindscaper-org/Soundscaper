/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { TracktionHostedAudio, type HostedAudioRuntime } from '../native/soundscaper-tracktion/wasm/tracktion-hosted-audio.ts';
import { TRACKTION_BLOCK_FRAMES, TracktionAudioQueue } from '../src/soundscaper/tracktion-audio-queue.ts';
import { TracktionCaptureQueue } from '../src/soundscaper/tracktion-capture-queue.ts';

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
