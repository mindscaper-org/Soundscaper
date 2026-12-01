/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createMidiExpressionIndex } from '../src/common/editor/engine/midi-expression.ts';
import { createMidiPlaneRenderer } from '../src/common/editor/engine/midi-synthesis.ts';
import { openMidiLibraryRenderer } from '../src/common/editor/engine/midi-library-renderer.ts';
import { createStandardDelayProcessor } from '../src/common/editor/first-party-effects/standard/delay-dsp.ts';
import { createOfflineNoiseGateProcessor } from '../src/common/editor/first-party-effects/standard/noise-gate-dsp.ts';
import type { MidiFileEvent } from '../src/common/editor/midi-file-types.ts';
import type { MidiNote } from '../src/common/editor/midi-model.ts';
import { createSessionStripMeterStore, stereoCorrelation } from '../src/common/editor/production-audio/strip-meter-session.ts';

const note: MidiNote = { id: 'a', pitch: 69, channel: 0, velocity: 127, startFrame: 3_900, durationFrames: 100 };

test('built-in expression orders selectors and controllers without sorting discarded note events', () => {
	let notePositionReads = 0;
	const events: MidiFileEvent[] = Array.from({ length: 1_000 }, (_, index) => ({
		status: 0x90, data: [60, 127],
		get frame() { notePositionReads += 1; return 1_000 - index; },
	}));
	events.push({ status: 0xb0, frame: 100, data: [7, 17] }, { status: 255, frame: 20, metaType: 0x21, data: [1] },
		{ status: 0xb0, frame: 100, data: [7, 93] }, { status: 0xb0, frame: 0, data: [7, 35] });
	const index = createMidiExpressionIndex(events);
	assert.equal(index.forNote(note).states.at(-1)!.volume, 93 / 127);
	assert.equal(index.forNote({ ...note, midiPort: 0 }).states.at(-1)!.volume, 35 / 127);
	assert.equal(notePositionReads, 0);
});

test('the built-in mixer reads only the written part of its output after synthesis', () => {
	const render = createMidiPlaneRenderer([note], 'sine', 48_000, [], 2);
	const expected = render(note.startFrame, note.durationFrames);
	const { value: output, reads } = observePcmReads(() => render(0, 8_192));
	for (let channel = 0; channel < output.length; channel += 1) {
		const plane = output[channel]!;
		assert.deepEqual(Array.from({ length: note.durationFrames }, (_, index) => plane[note.startFrame + index]),
			Array.from(expected[channel]!));
		assert.equal(plane[0], 0);
		assert.equal(plane[plane.length - 1], 0);
	}
	assert.ok(reads < note.durationFrames * 9, `read ${String(reads)} mixed samples`);
});

test('library MIDI reuses whole PCM planes and slices partial spans', async t => {
	const lengths: number[] = [];
	const renderer = await openMidiLibraryRenderer({ version: 1, notes: [note] }, async () => ({
		send: () => {}, close: () => {},
		render(channels) { lengths.push(channels[0]!.length); channels[1]!.fill(.5); },
	}));
	const subarray = t.mock.method(Float32Array.prototype, 'subarray');
	try {
		const first = await renderer.render(2_048, 512);
		assert.equal(first[1]!.at(-1), .5);
		assert.deepEqual(lengths, [1_024, 1_024, 512]);
		assert.equal(subarray.mock.callCount(), 0);
		const next = await renderer.render(3_850, 100);
		assert.deepEqual(lengths.slice(-4), [1_024, 266, 50, 50]);
		assert.equal(next[1]!.at(-1), .5);
		assert.equal(subarray.mock.callCount(), 6);
	} finally { await renderer.close(); }
});

test('muted multi-tap delay retains future echoes while skipping current tap reads', () => {
	const params = { time: .001, echoes: 30, echoGain: -3 };
	const input = [Float32Array.from({ length: 256 }, (_, index) => (index + 1) / 256)];
	const dry = [new Float32Array(input[0]!.length)];
	const { value: processor, reads } = observePcmReads(() => {
		const delay = createStandardDelayProcessor({ sampleRate: 8_000, channelCount: 1, params: { ...params, mix: 0 } });
		delay.processBlock(input, dry, input[0]!.length);
		return delay;
	});
	assert.deepEqual(dry, input);
	assert.ok(reads <= input[0]!.length, `read ${String(reads)} delay samples`);
	const reference = createStandardDelayProcessor({ sampleRate: 8_000, channelCount: 1, params });
	reference.processBlock(input, dry, input[0]!.length);
	processor.updateParams({ mix: 1 });
	const silence = [new Float32Array(400)];
	const a = [new Float32Array(400)], b = [new Float32Array(400)];
	processor.processBlock(silence, a, 400);
	reference.processBlock(silence, b, 400);
	assert.deepEqual(a, b);
});

test('a muted delay preserves the signed-zero result after wrapping its history', () => {
	const input = [Float32Array.of(-.25, -.5, .25, -.75, -0)];
	for (const mix of [0, -0]) {
		const delay = createStandardDelayProcessor({ sampleRate: 8_000, channelCount: 1,
			params: { time: .000125, echoes: 1, mix } });
		const output = [new Float32Array(input[0]!.length)];
		delay.processBlock(input, output, input[0]!.length);
		assert.equal(output[0]!.at(-1), -mix);
	}
});

test('linked noise gate stops measuring channels after a threshold crossing', t => {
	const channelCount = 8, frames = 128;
	const gate = createOfflineNoiseGateProcessor({ sampleRate: 8_000, channelCount,
		params: { attack: .001, lookahead: 0, threshold: -18 } });
	const input = Array.from({ length: channelCount }, (_, index) => new Float32Array(frames).fill(index === 0 ? .5 : .25));
	const output = Array.from({ length: channelCount }, () => new Float32Array(frames));
	const absolute = t.mock.method(Math, 'abs');
	gate.processBlock(input, output, frames);
	assert.equal(output[7]!.at(-1), .25);
	assert.equal(absolute.mock.callCount(), frames);
});

test('strip stereo levels and correlation preserve native, shared, resizable, and subclass PCM', () => {
	class CustomPlane extends Float32Array {}
	const ResizableBuffer = ArrayBuffer as unknown as new (length: number, options: { maxByteLength: number }) => ArrayBuffer;
	const stereo = [Float32Array.of(0, .3, -.9, -0), Float32Array.of(0, -.7, .4, -0)];
	const shared = stereo.map(plane => {
		const result = new Float32Array(new SharedArrayBuffer(plane.byteLength));
		result.set(plane);
		return result;
	});
	const resizable = stereo.map(plane => {
		const result = new Float32Array(new ResizableBuffer(plane.byteLength, { maxByteLength: plane.byteLength * 2 }));
		result.set(plane);
		return result;
	});
	const meter = createSessionStripMeterStore();
	const expectedCorrelation = stereoCorrelation(stereo);
	const labels = ['L', 'R'];
	for (const channels of [stereo, shared, resizable, stereo.map(plane => new CustomPlane(plane))]) {
		const reading = meter.update({ kind: 'master' }, { channels, channelLabels: labels });
		assert.equal(reading.correlation, expectedCorrelation);
		assert.deepEqual(reading.channels, channels.map((plane, index) => {
			let squareSum = 0;
			for (const sample of plane) squareSum += sample ** 2;
			return { label: labels[index], peak: Math.max(...plane.map(Math.abs)), rms: Math.sqrt(squareSum / plane.length) };
		}));
	}
});

test('the strip meter reads multichannel correlation after measuring additional live channels', () => {
	const left = Float32Array.of(1), right = Float32Array.of(1);
	let reads = 0;
	const extra = new Proxy(Float32Array.of(.25), { get(plane, key) {
		if (key === '0' && ++reads === 2) right[0] = -1;
		return Reflect.get(plane, key, plane) as unknown;
	} });
	const snapshot = createSessionStripMeterStore().update({ kind: 'master' }, {
		channels: [left, right, extra], channelLabels: ['L', 'R', 'extra'],
	});
	assert.equal(snapshot.correlation, -1);
});

function observePcmReads<T>(action: () => T): { value: T; reads: number } {
	const original = globalThis.Float32Array;
	let reads = 0;
	globalThis.Float32Array = new Proxy(original, { construct(target, args: [number]) {
		return new Proxy(new target(...args), { get(plane, key) {
			if (typeof key === 'string' && /^\d+$/u.test(key)) reads += 1;
			return Reflect.get(plane, key, plane) as unknown;
		} });
	} });
	try {
		const value = action();
		return { value, reads };
	} finally { globalThis.Float32Array = original; }
}
