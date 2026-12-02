/* SPDX-License-Identifier: AGPL-3.0-only */

import type { WmaDecodeSession } from './wma-codec.ts';

const PCM_CACHE_BYTES = 32 * 1024 * 1024;

/** Measure the exact decoded duration, retaining PCM only while it fits in memory. */
export async function prepareWmaImportDecoder(open: () => Promise<WmaDecodeSession>): Promise<WmaDecodeSession> {
	const probe = await open();
	const { sampleRate, channelCount } = probe;
	const blocks: (Float32Array<ArrayBuffer> | undefined)[] = [];
	let frameCount = 0;
	let cacheBytes = 0;
	try {
		for (let block = probe.read(); block; block = probe.read()) {
			frameCount += block.length / channelCount;
			cacheBytes += block.byteLength;
			if (cacheBytes <= PCM_CACHE_BYTES) blocks.push(block);
			else blocks.length = 0;
		}
	} finally { probe.close(); }
	if (frameCount === 0) throw new Error('The WMA file has no decoded samples.');
	const durationSeconds = frameCount / sampleRate;
	if (cacheBytes > PCM_CACHE_BYTES) {
		const decoder = await open();
		return Object.freeze({ sampleRate, channelCount, durationSeconds,
			read: () => decoder.read(), close: () => decoder.close() });
	}
	let next = 0;
	let closed = false;
	return Object.freeze({
		sampleRate, channelCount, durationSeconds,
		read() {
			if (closed) throw new Error('The WMA decoder is closed.');
			if (next === blocks.length) return null;
			const block = blocks[next]!;
			// Ownership of each block passes to the worker's consumer on read.
			blocks[next++] = undefined;
			return block;
		},
		close() {
			closed = true;
			blocks.length = 0;
		},
	});
}
