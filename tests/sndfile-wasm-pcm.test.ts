/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createSndfileWasmPcmDecoder, type SndfileWasmModule } from '../src/common/editor/sndfile-wasm-pcm.ts';
import createSndfileModule from '../src/common/editor/sndfile/native/sndfile-codec.mjs';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { ffmpegMsAdpcmWavFixture } from './helpers/ffmpeg-ms-adpcm-wav-fixture.ts';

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

test('bundled libsndfile emits precisely the authored MS ADPCM WAV frames', async (context) => {
	if (!('self' in globalThis)) {
		Object.defineProperty(globalThis, 'self', { configurable: true, value: { location: new URL(import.meta.url) } });
		context.after(() => { Reflect.deleteProperty(globalThis, 'self'); });
	}
	const { file, channels, frameCount, sampleRate } = ffmpegMsAdpcmWavFixture();
	const bytes = await file.arrayBuffer();
	const ranges = new WeakMap<Blob, ArrayBuffer>();
	const slice = file.slice.bind(file);
	file.slice = (start = 0, end = file.size) => {
		const range = slice(start, end);
		ranges.set(range, bytes.slice(start, end));
		return range;
	};
	const wasmBinary = await readFile(new URL('../src/common/editor/sndfile/native/sndfile-codec.wasm', import.meta.url));
	const decoder = await createSndfileWasmPcmDecoder(options => createSndfileModule({ ...options, wasmBinary }), range => {
		const bytes = ranges.get(range);
		assert.ok(bytes, 'libsndfile requests a source range');
		return bytes;
	});
	const session = decoder.open(file);
	try {
		assert.deepEqual(session.geometry, { sampleRate, channelCount: channels.length, frameCount });
		assertPcmChannelsEqual(session.read(4096), channels.map(plane => plane.subarray(0, 4096)));
		assertPcmChannelsEqual(session.read(4096), channels.map(plane => plane.subarray(4096, frameCount)));
		assert.equal(session.read(4096), null);
	} finally { session.close(); }
});
