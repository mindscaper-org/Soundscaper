/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { loadStaffPadWasm } from '../../../src/common/editor/staffpad/runtime.js';
import { multiTapDelayCases, multiTapDelayProject } from './multi_tap_delay_fixture.ts';
import { renderLegacyRouting } from './routing_render_fixture.ts';
import { pcm16Fixture } from './wave_fixture.ts';

async function renderDelay({ project, source, pcm, end }: ReturnType<typeof multiTapDelayProject>) {
	const output = await renderLegacyRouting(project, source, 0, end, { wave: pcm16Fixture(pcm, source.sampleRate) });
	const width = project.masterChannels;
	assert.equal(output.length, end * width * 4);
	return Array.from({ length: width }, (_, channel) =>
		Float32Array.from({ length: end }, (_, frame) => output.readFloatLE((frame * width + channel) * 4)));
}

function assertSamples(output: Float32Array[], expected: Float32Array[], tolerance: number) {
	for (const [channel, reference] of expected.entries()) {
		let error = 0;
		for (const [frame, sample] of reference.entries()) error = Math.max(error, Math.abs(output[channel]![frame]! - sample));
		assert.ok(error < tolerance, `channel ${channel}, maximum sample error ${error}`);
	}
}

function toneMagnitude(samples: Float32Array, rate: number, frequency: number) {
	let real = 0, imaginary = 0;
	for (const [index, value] of samples.entries()) {
		const angle = 2 * Math.PI * index;
		const window = .5 - .5 * Math.cos(angle / samples.length);
		real += window * value * Math.cos(angle * frequency / rate);
		imaginary += window * value * Math.sin(angle * frequency / rate);
	}
	return 4 * Math.hypot(real, imaginary) / samples.length;
}

export function assertSecondPitchedEcho(output: Float32Array[], firstEcho: Float32Array[]) {
	const { sampleRate, params } = multiTapDelayCases[3];
	const totalDelay = Math.round(params.time * sampleRate * 1.5);
	const ratio = 2 ** (params.pitchShift * params.echoes / 12);
	const gain = params.mix * 10 ** (params.echoGain * params.echoes / 20);
	for (const [channel, plane] of output.entries()) {
		const second = plane.map((value, frame) => value - firstEcho[channel]![frame]!);
		const preRoll = totalDelay - 2_400;
		assert.ok(second.subarray(0, preRoll).every(sample => Math.abs(sample) < 1e-6));
		assert.ok(second.subarray(preRoll, totalDelay).every(sample => Math.abs(sample) < .001));
		assert.ok(second.subarray(totalDelay, totalDelay + 1_024).some(sample => Math.abs(sample) > .01));
		assert.ok(second.subarray(25_600).every(sample => Math.abs(sample) < 1e-6));
		const steady = second.subarray(totalDelay + 2_800, totalDelay + 11_800);
		for (const [tone, amplitude] of [[217 + channel * 57, .123], [381 + channel * 37, .137]] as const) {
			const shifted = toneMagnitude(steady, sampleRate, tone * ratio);
			assert.ok(shifted > gain * amplitude * .5 && shifted < gain * amplitude * 1.5,
				`channel ${channel}, ${tone} Hz shifted tone magnitude ${shifted}`);
			assert.ok(toneMagnitude(steady, sampleRate, tone) < shifted / 5);
		}
	}
}

export function assertMultiTapDelayRender() {
	for (const scenario of multiTapDelayCases) test(`Tracktion renders multi-tap Delay on a ${scenario.label}`, async () => {
		const runtime = scenario.params.pitchShift ? await loadStaffPadWasm(await readFile(new URL('../../../src/common/editor/staffpad/staffpad.wasm', import.meta.url))) : undefined;
		const fixture = multiTapDelayProject(scenario, runtime);
		const output = await renderDelay(fixture);
		if (scenario.params.pitchShift < 0) {
			// Tiny phase changes during the second StaffPad analysis can amplify platform libm differences.
			// Check the first echo sample by sample and then isolate the second to check its pitch, level and timing.
			const first = multiTapDelayProject(scenario, runtime, true);
			const firstEcho = await renderDelay(first);
			assertSamples(firstEcho, first.expected, .001);
			assertSecondPitchedEcho(output, firstEcho);
		} else {
			assertSamples(output, fixture.expected, runtime ? .001 : 2e-6);
		}
	});
}
