/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_SPECTRUM_VIEW, nearestSpectrumPeak, panSpectrumView, zoomSpectrumView } from '../src/common/editor/spectrum-graph-view.ts';

test('spectrum zoom anchors each axis independently and pan stays within the plot', () => {
	const frequency = zoomSpectrumView(DEFAULT_SPECTRUM_VIEW, 'frequency', 2, 0.75);
	assert.deepEqual(frequency, { frequency: [0.375, 0.875], level: [0, 1] });
	const both = zoomSpectrumView(frequency, 'level', 2, 0.25);
	assert.deepEqual(both.level, [0.125, 0.625]);
	assert.deepEqual(panSpectrumView(both, -2, 2), { frequency: [0.5, 1], level: [0, 0.5] });
	assert.deepEqual(zoomSpectrumView(both, 'both', 0.1), DEFAULT_SPECTRUM_VIEW);
});

test('spectrum peak picking selects the nearest visible local maximum', () => {
	const values = [-100, -90, -15, -90, -80, -70, -5, -50, -90];
	const read = (index: number) => values[index]!;
	assert.equal(nearestSpectrumPeak(values.length, read, 0.42, DEFAULT_SPECTRUM_VIEW), 2);
	assert.equal(nearestSpectrumPeak(values.length, read, 0.75, { frequency: [0.8, 1], level: [0, 1] }), 6);
	assert.equal(nearestSpectrumPeak(values.length, read, 0.75, { frequency: [0.8, 1], level: [0.5, 1] }), null);
});
