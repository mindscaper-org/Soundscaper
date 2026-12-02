/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { sameProjectSnapshot } from '../src/common/editor/storage/project-snapshot-equality.ts';

test('large project arrays do not repeatedly search a linear list of keys', () => {
	const clips = Array.from({ length: 5_000 }, (_, index) => ({ id: `clip-${String(index)}`, frame: index }));
	const detached = structuredClone(clips);
	const nativeIncludes = Array.prototype.includes;
	let largeKeyListSearches = 0;
	Array.prototype.includes = function (this: unknown[], value: unknown, fromIndex?: number): boolean {
		if (this.length >= clips.length) largeKeyListSearches += 1;
		return nativeIncludes.call(this, value, fromIndex);
	};
	try {
		assert.equal(sameProjectSnapshot(clips, detached), true);
		assert.equal(largeKeyListSearches, 0);
	} finally { Array.prototype.includes = nativeIncludes; }
});

test('snapshots with identical key order do not need set membership lookups', (context) => {
	const left = [{ clip: 'a', frame: 100 }, { clip: 'b', frame: 200 }];
	const right = structuredClone(left);
	const nativeHas = Set.prototype.has;
	let searches = 0;
	context.mock.method(Set.prototype, 'has', function (this: Set<unknown>, value: unknown): boolean {
		if (value === 'clip' || value === 'frame') searches += 1;
		return nativeHas.call(this, value);
	});
	assert.equal(sameProjectSnapshot(left, right), true);
	assert.equal(searches, 0);
	assert.equal(sameProjectSnapshot(left[0], { frame: 100, clip: 'a' }), true);
});

test('snapshot comparison checks all bytes of offset views and their remaining tails', () => {
	const reference = new Uint8Array(79).map((_, index) => index);
	for (const offset of [1, 4]) {
		const left = new DataView(reference.buffer, offset, 67);
		const copy = reference.slice();
		const right = new DataView(copy.buffer, offset, 67);
		copy[offset - 1] = 255;
		copy[offset + 67] = 255;
		assert.equal(sameProjectSnapshot(left, right), true);
		copy[offset + 20] = 255;
		assert.equal(sameProjectSnapshot(left, right), false);
		copy[offset + 20] = reference[offset + 20]!;
		copy[offset + 66] = 255;
		assert.equal(sameProjectSnapshot(left, right), false);
	}
});

test('snapshot equality preserves array order and sparse holes', () => {
	assert.equal(sameProjectSnapshot([1, 2], [2, 1]), false);
	assert.equal(sameProjectSnapshot(new Array<unknown>(2), [undefined, undefined]), false);
	const sparse = new Array<number>(2);
	sparse[1] = 2;
	assert.equal(sameProjectSnapshot(sparse, structuredClone(sparse)), true);
});

test('snapshot equality handles cycles, binary values and dates', () => {
	const left: { self?: object; buffer: Uint8Array; date: Date } = { buffer: new Uint8Array([1, 2]), date: new Date(0) };
	const right: { self?: object; buffer: Uint8Array; date: Date } = { buffer: new Uint8Array([1, 2]), date: new Date(0) };
	left.self = left;
	right.self = right;
	assert.equal(sameProjectSnapshot(left, right), true);
	right.buffer[1] = 3;
	assert.equal(sameProjectSnapshot(left, right), false);
});

test('project snapshot equality ignores whether equal nested values share an object', () => {
	const shared = { gain: 1, mute: false };
	const withSharedState = {
		tracks: [{ id: 'left', state: shared }, { id: 'right', state: shared }],
	};
	const withSeparateState = {
		tracks: [
			{ id: 'left', state: { gain: 1, mute: false } },
			{ id: 'right', state: { gain: 1, mute: false } },
		],
	};

	assert.equal(sameProjectSnapshot(withSharedState, withSeparateState), true);
	assert.equal(sameProjectSnapshot(withSeparateState, withSharedState), true);
	assert.equal(sameProjectSnapshot(withSharedState, {
		tracks: [
			{ id: 'left', state: { gain: 1, mute: false } },
			{ id: 'right', state: { gain: 0.5, mute: false } },
		],
	}), false);
});
