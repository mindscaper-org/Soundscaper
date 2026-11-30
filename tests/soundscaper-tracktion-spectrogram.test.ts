/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { tracktionSpectrogramPcmWindows } from '../src/soundscaper/tracktion-spectrogram-pcm-window.ts';

test('processed spectrogram windows skip the leading PCM, reuse overlap and restart for an earlier window', async () => {
	const signal = new AbortController().signal;
	let opened = 0, pulls = 0, released = 0;
	const pcm = tracktionSpectrogramPcmWindows(32, 2, signal, async renderSignal => {
		opened++;
		return { sampleRate: 48_000, frameCount: 32, chunks: packets(), async dispose() { released++; } };
		async function* packets() {
			for (let start = 0; start < 32; start += 4) {
				renderSignal.throwIfAborted(); pulls++;
				yield [Float32Array.of(start, start + 1, start + 2, start + 3), Float32Array.of(-start, -start - 1, -start - 2, -start - 3)];
			}
		}
	});
	assert.equal(opened, 0);
	const tile = await pcm.readWindow(17, 21, signal);
	assert.deepEqual(tile, { startFrame: 17, endFrame: 21, channels: [Float32Array.of(17, 18, 19, 20), Float32Array.of(-17, -18, -19, -20)] });
	assert.equal(pulls, 6);
	assert.deepEqual((await pcm.readWindow(20, 26, signal)).channels[0], Float32Array.of(20, 21, 22, 23, 24, 25));
	assert.equal(pulls, 7);
	assert.deepEqual((await pcm.readWindow(1, 3, signal)).channels[0], Float32Array.of(1, 2));
	assert.equal(pulls, 8);
	assert.equal(opened, 2);
	assert.equal(released, 1);
	await Promise.all([pcm.dispose(), pcm.dispose()]);
	assert.equal(released, 2);
	await assert.rejects(pcm.readWindow(1, 3, signal), { name: 'AbortError' });
});

test('cancelling a tile aborts and releases its pending Tracktion stream', async () => {
	const session = new AbortController(), tile = new AbortController();
	let released = 0;
	const pcm = tracktionSpectrogramPcmWindows(32, 1, session.signal, async renderSignal => ({
		sampleRate: 48_000, frameCount: 32, chunks: {
			[Symbol.asyncIterator]: () => ({ next: () => new Promise<IteratorResult<readonly Float32Array[]>>((_resolve, reject) => {
				renderSignal.addEventListener('abort', () => reject(renderSignal.reason), { once: true });
				tile.abort();
			}) }),
		}, async dispose() { released++; },
	}));
	await assert.rejects(pcm.readWindow(0, 4, tile.signal), { name: 'AbortError' });
	assert.equal(released, 1);
	await pcm.dispose();
	assert.equal(released, 1);
});
