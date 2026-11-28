import assert from 'node:assert/strict';
import test from 'node:test';

import * as projectBin from '../src/common/editor/ui/workspace/project-bin-model.ts';

const { formatProjectBinDuration, projectBinPeakRanges } = projectBin;

test('the project-bin model omits the standalone peak aggregator', () => {
	assert.equal(Object.hasOwn(projectBin, 'aggregateProjectBinRanges'), false);
});

test('project-bin duration carries rounded seconds into the next minute', () => {
	assert.equal(formatProjectBinDuration(5_996, 100, 'en-US'), '1:00.0');
	assert.equal(formatProjectBinDuration(3_599_960, 1_000, 'en-US'), '60:00.0');
});

test('project-bin waveform fallback preserves opposite-polarity stereo peaks', () => {
	const channels = [new Float32Array([1, 0, -1]), new Float32Array([-1, 0, 1])];
	const ranges = projectBinPeakRanges({
		buffer: {
			length: 3,
			numberOfChannels: channels.length,
			getChannelData: (channel) => channels[channel],
		},
	}, { id: 'stereo', sourceDurationFrames: 3 }, 3);

	assert.deepEqual(ranges, [
		{ minimum: -1, maximum: 1 },
		{ minimum: 0, maximum: 0 },
		{ minimum: -1, maximum: 1 },
	]);
});

test('indexed project-bin peaks keep both channels within the selected source range', () => {
	const visual = { peaks: { levels: [{
		blockSize: 4,
		channels: [
			{ minimums: [-1, -0.2, -0.3, -1], maximums: [1, 0.2, 0.3, 1] },
			{ minimums: [-1, -0.5, -0.1, -1], maximums: [1, 0.1, 0.7, 1] },
		],
	}] } };
	const clip = { id: 'indexed-stereo', sourceStartFrame: 4, sourceDurationFrames: 8 };
	const expected = [
		{ minimum: -0.5, maximum: 0.2 },
		{ minimum: -0.3, maximum: 0.7 },
	];
	assert.deepEqual(projectBinPeakRanges(visual, clip, 2), expected);
	assert.deepEqual(projectBinPeakRanges(visual, { ...clip, reversed: true }, 2), [...expected].reverse());
});
