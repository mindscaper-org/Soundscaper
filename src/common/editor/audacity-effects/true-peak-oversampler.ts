/* SPDX-License-Identifier: AGPL-3.0-only */

import { TRUE_PEAK_FACTOR, TRUE_PEAK_RADIUS as RADIUS } from './true-peak-limiter-parameters.ts';

const CENTER = RADIUS * TRUE_PEAK_FACTOR;
const LENGTH = CENTER * 2 + 1;
const UP_LENGTH = RADIUS * 2 + 1;

// Unity-DC Blackman-windowed sinc. Interpolation uses its four polyphase
// branches; decimation low-passes the limited signal before discarding samples.
const kernel = Float64Array.from({ length: LENGTH }, (_, tap) => {
	const position = (tap - CENTER) / TRUE_PEAK_FACTOR;
	const sinc = position === 0 ? 1 : Math.sin(Math.PI * position) / (Math.PI * position);
	return sinc * (.42 - .5 * Math.cos(2 * Math.PI * tap / (LENGTH - 1))
		+ .08 * Math.cos(4 * Math.PI * tap / (LENGTH - 1)));
});
const sum = kernel.reduce((total, value) => total + value, 0);
for (let tap = 0; tap < LENGTH; tap++) kernel[tap] = kernel[tap]! / sum;

/** Mirrored histories make each FIR read contiguous across the ring boundary. */
export class TruePeakOversampler {
	private readonly up: Float32Array[];
	private readonly down: Float32Array[];
	private upCursor = 0;
	private downCursor = 0;
	constructor(channelCount: number) {
		this.up = Array.from({ length: channelCount }, () => new Float32Array(2 * UP_LENGTH));
		this.down = Array.from({ length: channelCount }, () => new Float32Array(2 * LENGTH));
	}

	upsample(input: readonly Float32Array[], output: readonly Float32Array[], frames: number): void {
		for (let frame = 0; frame < frames; frame++) {
			const cursor = this.upCursor;
			for (let channel = 0; channel < output.length; channel++) {
				const history = this.up[channel]!;
				history[cursor] = history[cursor + UP_LENGTH] = (input[channel] ?? input[0])?.[frame] ?? 0;
				for (let phase = 0; phase < TRUE_PEAK_FACTOR; phase++) {
					let value = 0;
					for (let tap = phase, index = cursor; tap < LENGTH; tap += TRUE_PEAK_FACTOR, index++) {
						value += kernel[tap]! * history[index]!;
					}
					output[channel]![frame * TRUE_PEAK_FACTOR + phase] = value * TRUE_PEAK_FACTOR;
				}
			}
			this.upCursor = cursor === 0 ? UP_LENGTH - 1 : cursor - 1;
		}
	}

	downsample(input: readonly Float32Array[], output: readonly Float32Array[], phase: number): void {
		for (let frame = 0; frame < output[0]!.length * TRUE_PEAK_FACTOR; frame++) {
			const cursor = this.downCursor;
			const write = frame % TRUE_PEAK_FACTOR === phase;
			for (let channel = 0; channel < output.length; channel++) {
				const history = this.down[channel]!;
				history[cursor] = history[cursor + LENGTH] = input[channel]![frame]!;
				if (!write) continue;
				let value = 0;
				for (let tap = 0; tap < LENGTH; tap++) {
					value += kernel[tap]! * history[cursor + tap]!;
				}
				output[channel]![Math.floor(frame / TRUE_PEAK_FACTOR)] = value;
			}
			this.downCursor = cursor === 0 ? LENGTH - 1 : cursor - 1;
		}
	}
}
