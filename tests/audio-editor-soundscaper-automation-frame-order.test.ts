/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { AutomationWriteCaptureSampleV21 } from '../src/common/editor/automation-write-mode-v21.ts';
import { appendAutomationCaptureSample } from '../src/soundscaper/editor-automation-capture.ts';

void test('sample-clock capture compares safe-integer positions without constructing BigInts', () => {
	const instantaneous = (id: string, position: AutomationWriteCaptureSampleV21['position'], value: number): AutomationWriteCaptureSampleV21 =>
		({ id, position, phase: 'gesture', laneValue: 1, controlValue: value, trimDelta: 0 });
	const start = instantaneous('start', 0, 0.125);
	const last = instantaneous('end', Number.MAX_SAFE_INTEGER, 0.25);
	const replacement = instantaneous('replacement', Number.MAX_SAFE_INTEGER, 0.375);
	const intermediate = instantaneous('backward', Number.MAX_SAFE_INTEGER - 1, 0.5);
	const samples: AutomationWriteCaptureSampleV21[] = [];
	let bigIntCalls = 0;
	const previous = globalThis.BigInt;
	try {
		globalThis.BigInt = new Proxy(previous, { apply(target, receiver, args) {
			bigIntCalls += 1;
			return Reflect.apply(target, receiver, args);
		} });
		appendAutomationCaptureSample(samples, start);
		appendAutomationCaptureSample(samples, last);
		appendAutomationCaptureSample(samples, replacement);
		assert.throws(() => appendAutomationCaptureSample(samples, intermediate), /non-monotonic/u);
	} finally { globalThis.BigInt = previous; }
	assert.deepEqual(samples, [start, replacement]);
	assert.equal(bigIntCalls, 0);

	const beats: AutomationWriteCaptureSampleV21[] = [];
	const first = instantaneous('one-third', { num: 1, den: 3 }, 0.125);
	const second = instantaneous('half', { num: 1, den: 2 }, 0.25);
	const equivalent = instantaneous('two-quarters', { num: 2, den: 4 }, 0.375);
	appendAutomationCaptureSample(beats, first);
	appendAutomationCaptureSample(beats, second);
	appendAutomationCaptureSample(beats, equivalent);
	assert.throws(() => appendAutomationCaptureSample(beats, instantaneous('quarter', { num: 1, den: 4 }, 0.5)), /non-monotonic/u);
	assert.deepEqual(beats, [first, equivalent]);
});
