/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createVideoThumbnailTimestampLookup } from '../src/common/editor/ui/timeline/video-thumbnail-timestamp-index.ts';

void test('I-frame filmstrips choose the nearest available source timestamp instead of a grid ordinal', () => {
	const candidates = [
		{ timestampSeconds: 0, sourceTimeSeconds: 0, url: 'zero' },
		{ sourceTimeSeconds: 8, url: 'eight' },
		{ sourceTimeSeconds: 16, url: 'sixteen' },
		{ sourceTimeSeconds: 8, url: 'later duplicate' },
	];
	const lookup = createVideoThumbnailTimestampLookup(candidates, { nearest: true })!;
	assert.equal(lookup(5)?.url, 'eight');
	assert.equal(lookup(10)?.url, 'eight');
	assert.equal(lookup(12)?.url, 'eight');
	assert.equal(lookup(15)?.url, 'sixteen');
	assert.equal(lookup(99)?.url, 'sixteen');
	assert.equal(lookup(NaN), undefined);
});

void test('thumbnail timestamp lookup preserves first authored matches and strict tolerance without rescanning the catalog', () => {
	let reads = 0;
	const candidates = Array.from({ length: 10_000 }, (_, index) => ({ url: `blob:${index}`, get timestamp() { reads++; return index / 10; } }));
	const lookup = createVideoThumbnailTimestampLookup(candidates)!;
	reads = 0;
	for (let index = 0; index < 100; index++) assert.equal(lookup(index * 9.1)?.url, `blob:${index * 91}`);
	assert.equal(reads, 0, '100 viewport cells perform zero repeated catalog timestamp reads');
	const overlap = [{ timestamp: 1.04, url: 'first' }, { timestamp: 1.01, url: 'second' }, { timestamp: 1.04, url: 'duplicate' }];
	const exact = createVideoThumbnailTimestampLookup(overlap)!;
	for (const value of [0, 0.96, 1, 1.05, 1.09, 2]) assert.equal(exact(value), overlap.find(candidate => Math.abs(candidate.timestamp - value) < 0.05));
});

void test('filmstrip queries collapse duplicate timestamps while preserving authored order and nearest ties', () => {
	const outside = { timestamp: 0, url: 'out of range' };
	const dense = Array.from({ length: 10_000 }, (_, index) => ({ timestamp: 1.08 - index % 20 / 200, url: String(index) }));
	const candidates = [outside, ...dense, { timestamp: 1.08, url: 'duplicate' }];
	const lookup = createVideoThumbnailTimestampLookup(candidates)!;
	const queries = [0.98, 1, 1.05, 1.1, 1.12, 1.13, 1.15];
	const expected = queries.map(time => candidates.find(({ timestamp }) => Math.abs(timestamp - time) < 0.05));
	assert.deepEqual(queries.map(lookup), expected);
	const abs = Math.abs;
	let comparisons = 0;
	Math.abs = value => { comparisons++; return abs(value); };
	try { assert.deepEqual(queries.map(lookup), expected); } finally { Math.abs = abs; }
	assert.ok(comparisons < 300, `used ${String(comparisons)} timestamp comparisons`);
	const nearest = createVideoThumbnailTimestampLookup(candidates, { nearest: true })!;
	assert.equal(nearest(1.11), dense[0]);
	assert.equal(nearest(1.08), dense[0]);
	assert.equal(createVideoThumbnailTimestampLookup([{ timestamp: 2, url: 'later time' }, { timestamp: 0, url: 'earlier time' }], { nearest: true })!(1)?.url, 'earlier time');
});
