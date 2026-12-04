/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createSampleRateConverter } from '../src/common/editor/sample-rate/converter.ts';

test('delivery sample-rate conversion keeps channel order and exact extent across arbitrary input chunks', () => {
	const source = [Float32Array.from({ length: 10_801 }, (_, frame) => 0.3 * Math.sin(2 * Math.PI * frame / 41)),
		new Float32Array(10_801)];
	const frames = Math.ceil(source[0]!.length * 48_000 / 44_100);
	const whole = convert(source, 8_192, frames);
	const fragmented = convert(source, 319, frames);
	assert.equal(whole[0]!.length, frames);
	assert.ok(whole[0]!.some(sample => Math.abs(sample) > 0.25));
	assert.ok(whole[1]!.every(sample => sample === 0));
	for (let frame = 0; frame < frames; frame++) {
		assert.ok(Math.abs(whole[0]![frame]! - fragmented[0]![frame]!) < 1e-6);
	}
});

test('delivery sample-rate conversion adds only requested tail silence and keeps equal-rate PCM', () => {
	const converter = createSampleRateConverter(48_000, 48_000, 1);
	const source = [Float32Array.of(0.1, 0.4, -0.5)];
	assert.equal(converter.push(source), source);
	assert.deepEqual(converter.finish(5), [new Float32Array(2)]);
	assert.throws(() => converter.push(source), /closed/u);
});

function convert(source: readonly Float32Array[], chunk: number, frames: number): Float32Array[] {
	const converter = createSampleRateConverter(44_100, 48_000, source.length);
	const output = source.map(() => new Float32Array(frames));
	let cursor = 0;
	function append(part: readonly Float32Array[]): void {
		for (const [channel, plane] of part.entries()) output[channel]!.set(plane, cursor);
		cursor += part[0]!.length;
	}
	try {
		for (let offset = 0; offset < source[0]!.length; offset += chunk) {
			append(converter.push(source.map(plane => plane.subarray(offset, offset + chunk))));
		}
		append(converter.finish(frames));
		assert.equal(cursor, frames);
		return output;
	} finally {
		converter.close();
	}
}
