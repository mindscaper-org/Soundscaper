/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { applyAudacityClassicFilter } from '../src/common/editor/audacity-effects/realtime.js';
import { createAudacityLiveProcessor } from '../src/common/editor/audacity-effects/live.js';

const RATE = 48_000;
const FREQUENCY = 23_999;
const FRAMES = RATE * 4;
const input = Float32Array.from({ length: FRAMES }, (_, frame) => .5 * Math.sin(2 * Math.PI * FREQUENCY * frame / RATE));

function toneAmplitude(samples: Float32Array, frequency = FREQUENCY): number {
	const start = samples.length / 2;
	let real = 0, imaginary = 0;
	for (let frame = start; frame < samples.length; frame++) {
		const phase = 2 * Math.PI * frequency * frame / RATE;
		real += samples[frame]! * Math.cos(phase);
		imaginary -= samples[frame]! * Math.sin(phase);
	}
	return 2 * Math.hypot(real, imaginary) / (samples.length - start);
}

for (const family of ['chebyshev-i', 'chebyshev-ii'] as const) {
	for (const direction of ['lowpass', 'highpass'] as const) {
		test(`${family} ${direction} preserves the passband and attenuates the stopband at odd and even orders`, () => {
			const low = 500, high = 15_000;
			const tones = Float32Array.from({ length: RATE }, (_, frame) => (
				0.25 * (Math.sin(2 * Math.PI * low * frame / RATE) + Math.sin(2 * Math.PI * high * frame / RATE))
			));
			const [pass, stop] = direction === 'lowpass' ? [low, high] : [high, low];
			for (const order of [3, 4]) {
				const [output] = applyAudacityClassicFilter([tones], RATE, {
					family, direction, order, cutoffHz: 6_000, passbandRippleDb: 1, stopbandAttenuationDb: 40,
				});
				const passed = toneAmplitude(output!, pass);
				const stopped = toneAmplitude(output!, stop);
				assert.ok(passed > 0.21 && passed < 0.26, `Order ${order} passband amplitude was ${passed}.`);
				assert.ok(stopped < 0.025, `Order ${order} stopband amplitude was ${stopped}.`);
			}
		});
	}
}

for (const direction of ['lowpass', 'highpass'] as const) {
	const params = { family: 'butterworth', direction, order: 1, cutoffHz: FREQUENCY };
	test(`Classic Filters selection ${direction} honors the authored supported near-Nyquist cutoff`, () => {
		const actual = toneAmplitude(applyAudacityClassicFilter([input], RATE, params)[0]!);
		assert.ok(Math.abs(actual - .5 / Math.sqrt(2)) < .0001,
			`The stated cutoff must be the -3 dB point; observed amplitude ${actual}.`);
	});
	test(`Classic Filters live ${direction} honors the same near-Nyquist cutoff`, () => {
		const processor = createAudacityLiveProcessor('audacity-classic-filters', RATE, params);
		const output = new Float32Array(FRAMES);
		for (let start = 0; start < FRAMES; start += 128) processor.process([input.subarray(start, start + 128)], [output.subarray(start, start + 128)]);
		const actual = toneAmplitude(output);
		assert.ok(Math.abs(actual - .5 / Math.sqrt(2)) < .0001,
			`The rack and Apply must share the exact authored -3 dB point; observed ${actual}.`);
	});
}
