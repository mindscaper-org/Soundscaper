/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { videoTimingProbeMedia } from './browser/fixtures/video-timing-probe-media.js';
import { readProgressiveIsoSampleTiming } from '../src/common/editor/video-progressive-iso-timing.ts';
import { demuxVideoTiming } from '../src/common/editor/video-timing-demux.ts';
import { createVideoTimingDemuxReader } from '../src/common/editor/video-timing-demux-reader.ts';

test('Mediabunny reads exact contiguous progressive MP4 sample timing through bounded ranges', async () => {
	const fixture = videoTimingProbeMedia.find(({ id }) => id === 'cfr-25fps-mp4-v1')!;
	const bytes = Buffer.from(fixture.file.buffer);
	// A progressive track without composition offsets presents in decode order.
	for (const type of ['ctts', 'elst']) {
		const offset = bytes.indexOf(type);
		assert.ok(offset >= 0);
		bytes.set(Buffer.from('free'), offset);
	}
	const blob = new Blob([Uint8Array.from(bytes)], { type: 'video/mp4' });
	const contract = { trackId: 1, timescale: 12_800, sampleCount: 22, mediaStart: 0n, leadingDelay: 0n };
	const reported = await readProgressiveIsoSampleTiming(createVideoTimingDemuxReader(blob), contract);
	const expected = Array.from({ length: 22 }, (_, frame) => BigInt(frame) * 512n);
	assert.deepEqual(reported?.composition, expected);
	assert.deepEqual(reported?.durations, Array<bigint>(22).fill(512n));
	assert.deepEqual((await demuxVideoTiming(blob)).presentationTicks, expected);
});
