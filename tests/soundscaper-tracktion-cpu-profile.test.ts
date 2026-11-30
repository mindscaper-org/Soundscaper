/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createTracktionCpuProfiler, readTracktionEffectTimings } from '../desktop/tracktion-cpu-profile.ts';

const key = '["track","track-a","effect-a"]';

test('Tracktion reports effect block time alongside editor CPU usage and resets the sample on close', async () => {
	let now = 100, seconds = 1;
	const profile = createTracktionCpuProfiler({
		now: () => now, editorCpuSeconds: () => seconds,
		readEffects: async () => [{ key, elapsedPercent: 12.5 }],
	});
	assert.equal((await profile.capture()).editorCpuPercent, null);
	now += 1000;
	seconds += .25;
	assert.deepEqual(await profile.capture(), { durationMs: 1000, editorCpuPercent: 25,
		effects: [{ key, elapsedPercent: 12.5, calls: null, cpuPercent: null }] });
	await profile.cancel();
	assert.equal((await profile.capture()).editorCpuPercent, null);
});

test('Tracktion profile pages reject invalid identities, percentages and pagination', () => {
	assert.deepEqual(readTracktionEffectTimings({ effects: [{ key, elapsedPercent: 25 }], nextOffset: null }, 0),
		{ effects: [{ key, elapsedPercent: 25 }], nextOffset: null });
	assert.throws(() => readTracktionEffectTimings({ effects: [{ key: 'track-a', elapsedPercent: 25 }], nextOffset: null }, 0));
	assert.throws(() => readTracktionEffectTimings({ effects: [{ key, elapsedPercent: 101 }], nextOffset: null }, 0));
	assert.throws(() => readTracktionEffectTimings({ effects: [], nextOffset: 0 }, 0));
});
