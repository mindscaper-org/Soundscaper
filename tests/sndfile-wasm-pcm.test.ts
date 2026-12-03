/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createSndfileWasmPcmDecoder, type SndfileWasmModule } from '../src/common/editor/sndfile-wasm-pcm.ts';

test('the WASM decoder copies each Float32 packet into independent channel planes', async () => {
	const source = new Blob([new Uint8Array(12)]);
	const samples = Float32Array.of(0.25, -0.5, 0.75, -1);
	let closeCount = 0;
	const module: SndfileWasmModule = {
		HEAPF32: samples,
		_scsnd_open: () => 1,
		_scsnd_rate: () => 44100,
		_scsnd_channels: () => 2,
		_scsnd_frames: () => 2,
		_scsnd_read: () => 2,
		_scsnd_samples: () => 0,
		_scsnd_close() { closeCount++; },
	};
	const decoder = await createSndfileWasmPcmDecoder(async () => module, () => { throw new Error('Unexpected source read.'); });
	const session = decoder.open(source);
	assert.deepEqual(session.geometry, { sampleRate: 44100, channelCount: 2, frameCount: 2 });
	assert.throws(() => decoder.open(source), /already open/u);
	const chunk = session.read();
	assert.deepEqual(chunk, [Float32Array.of(0.25, 0.75), Float32Array.of(-0.5, -1)]);
	samples.fill(0);
	assert.equal(chunk?.[0]?.[0], 0.25);
	assert.equal(session.read(), null);
	session.close();
	session.close();
	assert.equal(closeCount, 1);
});
