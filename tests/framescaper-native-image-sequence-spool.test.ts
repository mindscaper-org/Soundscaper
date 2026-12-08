/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveNativeMediaImageSequence } from '../src/common/editor/native-media-image-sequence.ts';
import { withFramescaperImageSequenceFrames } from '../src/framescaper/editor-native-image-sequence-frames.ts';

test('image-sequence staging falls back to picker replay when the spool runs out of space mid-frame', async () => {
	const fileNames = ['A.0001.png', 'A.0002.png'];
	const selection = resolveNativeMediaImageSequence({ fileNames, frameRate: { num: 30, den: 1 } });
	const reads: string[] = [];
	const files = fileNames.map((name, index) => ({
		name, byteLength: 2,
		*chunks() { reads.push(name); yield Uint8Array.of(index); yield Uint8Array.of(index + 1); },
	}));
	let writes = 0;
	let discards = 0;
	const bytes = await withFramescaperImageSequenceFrames(selection, files, async (size) => {
		assert.equal(size, 4);
		return {
			byteLength: 0,
			write: async () => { if (++writes === 2) throw new DOMException('Full', 'QuotaExceededError'); },
			complete: () => { throw new Error('The discarded spool must not be completed.'); },
			abort: async () => { discards += 1; },
		};
	}, async (entries, chunks) => {
		const result: number[] = [];
		for (const index of entries.keys()) for await (const chunk of chunks(index)) result.push(...chunk);
		return result;
	});
	assert.deepEqual(bytes, [0, 1, 1, 2]);
	assert.deepEqual(reads, [...fileNames, ...fileNames]);
	assert.equal(writes, 2);
	assert.equal(discards, 1);
});
