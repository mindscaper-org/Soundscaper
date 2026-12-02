/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { TruePeakOversampler } from '../src/common/editor/audacity-effects/true-peak-oversampler.ts';
import { TRUE_PEAK_FACTOR, TRUE_PEAK_RADIUS } from '../src/common/editor/audacity-effects/true-peak-limiter-parameters.ts';
import { createLoudnessPowerHistogram } from '../src/common/editor/audacity-effects/loudness-power-histogram.ts';
import { ComplementaryCrossover } from '../src/common/editor/complementary-crossover.ts';

test('true peak FIR keeps the same taps across wraparound, block boundaries and every phase', () => {
	const factor = TRUE_PEAK_FACTOR;
	const center = TRUE_PEAK_RADIUS * factor;
	const length = center * 2 + 1;
	const kernel = Array.from({ length }, (_, tap) => {
		const position = (tap - center) / factor;
		const sinc = position === 0 ? 1 : Math.sin(Math.PI * position) / (Math.PI * position);
		return sinc * (.42 - .5 * Math.cos(2 * Math.PI * tap / (length - 1)) + .08 * Math.cos(4 * Math.PI * tap / (length - 1)));
	});
	const sum = kernel.reduce((total, tap) => total + tap, 0);
	const weights = kernel.map(tap => tap / sum);
	const blockSizes = [17, 1, 128, 63, 2, 511, 33];
	const frames = blockSizes.reduce((total, size) => total + size, 0);
	const input = Float32Array.from({ length: frames }, (_, frame) => ((frame * 23 % 101) - 50) / 64);
	const reference = Float32Array.from({ length: frames * factor }, (_, frame) => {
		let value = 0;
		for (let tap = frame % factor, age = 0; tap < length; tap += factor, age++) {
			value += weights[tap]! * (input[Math.floor(frame / factor) - age] ?? 0);
		}
		return value * factor;
	});
	const oversampler = new TruePeakOversampler(1);
	let offset = 0;
	for (const [index, count] of blockSizes.entries()) {
		const phase = index % factor;
		const upsampled = new Float32Array(count * factor);
		const downsampled = new Float32Array(count);
		oversampler.upsample([input.subarray(offset, offset + count)], [upsampled], count);
		assert.deepEqual(upsampled, reference.subarray(offset * factor, (offset + count) * factor));
		oversampler.downsample([upsampled], [downsampled], phase);
		assert.deepEqual(downsampled, Float32Array.from({ length: count }, (_, frame) => {
			const end = (offset + frame) * factor + phase;
			let value = 0;
			for (let tap = 0; tap < length; tap++) value += weights[tap]! * (reference[end - tap] ?? 0);
			return value;
		}));
		offset += count;
	}
});

test('sparse loudness powers preserve ordered counts across regular and high bins', () => {
	const histogram = createLoudnessPowerHistogram();
	const absolute = (-70 + 0.691) / 10;
	const power = (index: number) => 10 ** (-absolute / 65_536 * (index + 1) + absolute);
	assert.equal(histogram.meanPower(), 0);
	assert.equal(histogram.add(1e-12), 0);
	for (const index of [70_037, 32, 65_535, 65_536, 70_037, 65_504, 31]) assert.equal(histogram.add(power(index)), 1);
	assert.equal(histogram.meanPower(), (power(65_504) + power(65_535) + power(65_536) + power(70_037) * 2) / 5);
	assert.equal(histogram.add(power(65_535)), 1);
	assert.equal(histogram.meanPower(), (power(65_504) + power(65_535) * 2 + power(65_536) + power(70_037) * 2) / 6);
});

test('steady and reconfigured crossover output follows the exact smoothing recurrence', () => {
	const rate = 48_000;
	const design = (frequency: number) => {
		const k = Math.tan(Math.PI * frequency / rate);
		return k / (1 + k);
	};
	const smoothing = 1 - Math.exp(-1 / (0.005 * rate));
	const crossover = new ComplementaryCrossover(rate, 1, 250);
	let target = design(250), coefficient = target, previous = 0, state = 0;
	for (let frame = 0; frame < 32_000; frame++) {
		if (frame === 2_000 || frame === 16_000) {
			const frequency = frame === 2_000 ? 2_000 : 40;
			crossover.configure(frequency);
			target = design(frequency);
		}
		if (frame === 28_000) {
			crossover.reset();
			coefficient = target;
			previous = 0;
			state = 0;
		}
		const input = ((frame * 37 % 251) - 125) / 128;
		coefficient += smoothing * (target - coefficient);
		state = coefficient * (input + previous) + (1 - 2 * coefficient) * state;
		previous = input;
		crossover.tick();
		assert.equal(crossover.low(input, 0), state);
	}
});
