/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { encodeAiff } from '../src/common/editor/aiff.js';
import {
	createAiffBlobPcmChunkReader,
	inspectAiffBlobPcm,
} from '../src/common/editor/aiff-pcm-chunk-reader.ts';
import { libsndfileAiffAlignmentFixture } from './helpers/libsndfile-aiff-alignment-fixture.ts';

function encodedAiff(
	channels: Float32Array[],
	options: Readonly<{
		sampleRate: number;
		sampleFormat: 'int16' | 'int24' | 'int32' | 'float32';
		dither?: 'none';
	}>,
): Uint8Array<ArrayBuffer> {
	const encoded = encodeAiff(channels, options);
	assert.ok(encoded instanceof Uint8Array);
	const copy = new Uint8Array(encoded.byteLength);
	copy.set(encoded);
	return copy;
}

function trackedSource(bytes: Uint8Array<ArrayBuffer>) {
	const blob = new Blob([bytes.buffer]);
	const reads: Array<readonly [number, number]> = [];
	return {
		reads,
		source: {
			size: blob.size,
			slice(start: number, end: number) {
				reads.push([start, end]);
				return blob.slice(start, end);
			},
		},
	};
}

test('bounded AIFF inspection and chunk reads decode signed big-endian PCM', async () => {
	const encoded = encodedAiff([
		Float32Array.of(-1, -0.5, 0, 0.5, 0.999),
		Float32Array.of(0.25, -0.25, 0.75, -0.75, 0),
	], { sampleRate: 44_100, sampleFormat: 'int16', dither: 'none' });
	const { source, reads } = trackedSource(encoded);

	const descriptor = await inspectAiffBlobPcm(source);
	assert.deepEqual(descriptor, {
		container: 'aiff',
		encoding: 'pcm-integer',
		sampleFormat: 'int16',
		sampleRate: 44_100,
		channelCount: 2,
		frameCount: 5,
		bitDepth: 16,
		bytesPerSample: 2,
		blockAlign: 4,
		byteRate: 176_400,
		dataOffset: 54,
		dataByteLength: 20,
		formByteLength: encoded.byteLength,
		sourceByteLength: encoded.byteLength,
		markers: [],
	});
	assert.ok(reads.every(([start, end]) => end - start <= 18));
	assert.equal(reads.some(([start, end]) => start === 54 && end > start), false);

	const reader = createAiffBlobPcmChunkReader(source, { descriptor, chunkFrames: 2 });
	assert.equal(reader.chunkCount, 3);
	const first = await reader.readChunk(0);
	const final = await reader.readChunk(2);
	assert.deepEqual([...first.channels[0]!], [-1, -0.5]);
	assert.deepEqual([...first.channels[1]!], [0.25, -0.25]);
	assert.equal(first.final, false);
	assert.equal(final.frameOffset, 4);
	assert.equal(final.frames, 1);
	assert.equal(final.final, true);
	assert.ok(Math.abs(final.channels[0]![0]! - 0.998_992_919_921_875) < 1e-12);
	assert.equal(final.channels[1]![0], 0);
	assert.deepEqual(reads.at(-2), [54, 62]);
	assert.deepEqual(reads.at(-1), [70, 74]);
});

test('AIFF PCM reads preserve 24-bit and 32-bit integer sample geometry', async () => {
	for (const sampleFormat of ['int24', 'int32'] as const) {
		const encoded = encodedAiff([
			Float32Array.of(-1, -0.5, 0, 0.5),
		], { sampleRate: 48_000, sampleFormat, dither: 'none' });
		const descriptor = await inspectAiffBlobPcm(new Blob([encoded.buffer]));
		const reader = createAiffBlobPcmChunkReader(new Blob([encoded.buffer]), {
			descriptor,
			chunkFrames: 4,
		});
		const chunk = await reader.readChunk(0);

		assert.equal(descriptor.sampleFormat, sampleFormat);
		assert.deepEqual([...chunk.channels[0]!], [-1, -0.5, 0, 0.5]);
	}
});

test('packed 24-bit AIFF decoding reads bytes directly and sign-extends each channel', async (context) => {
	const scale = 0x80_0000;
	const channels = [Float32Array.of(-1, -0x01_2345 / scale, 0x7f_ffff / scale),
		Float32Array.of(0x01_2345 / scale, -1 / scale, 1 / scale)];
	const encoded = encodedAiff(channels, { sampleRate: 48_000, sampleFormat: 'int24', dither: 'none' });
	const { source } = trackedSource(encoded);
	const descriptor = await inspectAiffBlobPcm(source);
	const reader = createAiffBlobPcmChunkReader(source, { descriptor });
	const byteReads = context.mock.method(DataView.prototype, 'getUint8');
	const result = await reader.readChunk(0);
	assert.deepEqual(result.channels, channels);
	assert.equal(byteReads.mock.callCount(), 0);
});

test('libsndfile mono AIFF and AIFF-C retain their authored PCM when SSND includes the alignment byte', async () => {
	const { files, frameCount, sampleRate, samples } = libsndfileAiffAlignmentFixture();
	for (const file of files) {
		const { source, reads } = trackedSource(new Uint8Array(await file.arrayBuffer()));
		const descriptor = await inspectAiffBlobPcm(source);
		assert.equal(descriptor.frameCount, frameCount);
		assert.equal(descriptor.sampleRate, sampleRate);
		assert.equal(descriptor.dataByteLength, frameCount * 3);
		assert.deepEqual(reads.filter(([start]) => start >= descriptor.dataOffset), [[file.size - 1, file.size]]);
		const chunk = await createAiffBlobPcmChunkReader(source, { descriptor }).readChunk(0);
		assert.deepEqual(chunk.channels[0], samples, file.name);
		assert.deepEqual(reads.at(-1), [descriptor.dataOffset, file.size - 1]);
	}
});

test('an included AIFF alignment byte must be zero and end on an even boundary', async () => {
	const file = libsndfileAiffAlignmentFixture().files[0]!;
	const bytes = new Uint8Array(await file.arrayBuffer());
	bytes[bytes.length - 1] = 1;
	await assert.rejects(inspectAiffBlobPcm(new Blob([bytes])), /declared PCM geometry/u);

	const stereo = encodedAiff([Float32Array.of(0.25), Float32Array.of(-0.25)],
		{ sampleRate: 44_100, sampleFormat: 'int24', dither: 'none' });
	const extra = new Uint8Array(stereo.length + 2);
	extra.set(stereo);
	const view = new DataView(extra.buffer);
	view.setUint32(4, extra.length - 8, false);
	view.setUint32(42, 8 + 7, false);
	await assert.rejects(inspectAiffBlobPcm(new Blob([extra])), /declared PCM geometry/u);
});

test('libsndfile AIFF-C integer tags retain their width, byte order, and exact PCM', async () => {
	const path = new URL('./fixtures/libsndfile-aifc-integer.json', import.meta.url);
	const variants = JSON.parse(await readFile(path, 'ascii')) as Record<string, string>;
	const pattern = [-6542089, 2393443, 4980736, -1835008, 262144, -3670016];
	for (const [name, base64] of Object.entries(variants)) {
		const encoded = Uint8Array.from(Buffer.from(base64, 'base64'));
		const file = new Blob([encoded]);
		const descriptor = await inspectAiffBlobPcm(file);
		assert.equal(descriptor.container, 'aifc', name);
		assert.equal(descriptor.sampleRate, 44_100, name);
		assert.equal(descriptor.frameCount, 51, name);
		assert.equal(descriptor.channelCount, 2, name);
		assert.equal(descriptor.bitDepth, name.includes('24') ? 24 : 32, name);
		assert.equal(descriptor.littleEndian ?? false, name.startsWith('little'), name);
		const reader = createAiffBlobPcmChunkReader(file, { descriptor, chunkFrames: 17 });
		for (const index of [0, 1, 2]) {
			const chunk = await reader.readChunk(index);
			for (const [channel, samples] of chunk.channels.entries()) {
				for (const [frame, value] of samples.entries()) {
					const expected = pattern[((chunk.frameOffset + frame) * 2 + channel) % pattern.length]! / 8388608;
					assert.equal(value, expected, name);
				}
			}
		}
		const comm = Buffer.from(encoded.buffer).indexOf('COMM');
		assert.ok(comm >= 0, name);
		new DataView(encoded.buffer).setUint16(comm + 14, 16, false);
		await assert.rejects(inspectAiffBlobPcm(new Blob([encoded])), /AIFF-C compression/);
	}
});

test('AIFF-C admission and chunk reads decode first-party big-endian float32 PCM', async () => {
	const encoded = encodedAiff([
		Float32Array.of(-1.25, -0.5, 0, 0.5),
		Float32Array.of(0.25, -0.25, 1.5, -1.5),
	], { sampleRate: 48_000, sampleFormat: 'float32' });
	const { source, reads } = trackedSource(encoded);

	const descriptor = await inspectAiffBlobPcm(source);
	assert.deepEqual(descriptor, {
		container: 'aifc',
		encoding: 'ieee-float',
		sampleFormat: 'float32',
		aifcCompression: 'fl32',
		sampleRate: 48_000,
		channelCount: 2,
		frameCount: 4,
		bitDepth: 32,
		bytesPerSample: 4,
		blockAlign: 8,
		byteRate: 384_000,
		dataOffset: 92,
		dataByteLength: 32,
		formByteLength: encoded.byteLength,
		sourceByteLength: encoded.byteLength,
		markers: [],
	});
	const reader = createAiffBlobPcmChunkReader(source, { descriptor, chunkFrames: 2 });
	assert.deepEqual([...((await reader.readChunk(0)).channels[0]!)], [-1.25, -0.5]);
	assert.deepEqual([...((await reader.readChunk(1)).channels[1]!)], [1.5, -1.5]);
	assert.deepEqual(reads.at(-2), [92, 108]);
	assert.deepEqual(reads.at(-1), [108, 124]);
});

test('AIFF admission rejects unsupported AIFC, geometry, truncation, and excess chunks', async () => {
	const integer = encodedAiff([Float32Array.of(-1, 0, 0.5)], {
		sampleRate: 48_000,
		sampleFormat: 'int16',
		dither: 'none',
	});
	const floating = encodedAiff([Float32Array.of(0.25)], {
		sampleRate: 48_000,
		sampleFormat: 'float32',
	});
	const wrongVersion = floating.slice();
	new DataView(wrongVersion.buffer).setUint32(20, 0, false);
	await assert.rejects(
		inspectAiffBlobPcm(new Blob([wrongVersion.buffer])),
		/AIFF-C.*version|FVER/iu,
	);
	const compressed = floating.slice();
	compressed.set(new TextEncoder().encode('ulaw'), 50);
	await assert.rejects(
		inspectAiffBlobPcm(new Blob([compressed.buffer])),
		/AIFF-C.*compression|fl32/iu,
	);
	const malformedName = floating.slice();
	malformedName[54] = 255;
	await assert.rejects(
		inspectAiffBlobPcm(new Blob([malformedName.buffer])),
		/AIFF-C.*compression name/iu,
	);

	const unsupportedDepth = integer.slice();
	new DataView(unsupportedDepth.buffer).setUint16(26, 33, false);
	await assert.rejects(
		inspectAiffBlobPcm(new Blob([unsupportedDepth.buffer])),
		/bit depth/iu,
	);

	const mismatchedFrames = integer.slice();
	new DataView(mismatchedFrames.buffer).setUint32(22, 4, false);
	await assert.rejects(
		inspectAiffBlobPcm(new Blob([mismatchedFrames.buffer])),
		/PCM geometry|sound data/iu,
	);
	await assert.rejects(
		inspectAiffBlobPcm(new Blob([integer.buffer.slice(0, integer.byteLength - 1)])),
		/truncated|FORM/iu,
	);
	await assert.rejects(
		inspectAiffBlobPcm(new Blob([integer.buffer]), { maxChunks: 1 }),
		/chunk inspection limit/iu,
	);
});

test('AIFF chunk readers reject descriptor drift and preserve cancellation', async () => {
	const encoded = encodedAiff([Float32Array.of(-1, 0, 0.5)], {
		sampleRate: 48_000,
		sampleFormat: 'int16',
		dither: 'none',
	});
	const source = new Blob([encoded.buffer]);
	const descriptor = await inspectAiffBlobPcm(source);
	for (const candidate of [
		{ ...descriptor, sourceByteLength: descriptor.sourceByteLength + 1 },
		{ ...descriptor, frameCount: descriptor.frameCount + 1 },
		{ ...descriptor, dataOffset: descriptor.dataOffset + 1 },
	]) {
		assert.throws(
			() => createAiffBlobPcmChunkReader(source, { descriptor: candidate }),
			/descriptor|geometry|range|different-sized/iu,
		);
	}

	const reader = createAiffBlobPcmChunkReader(source, { descriptor, chunkFrames: 2 });
	await assert.rejects(reader.readChunk(-1), /chunk index/iu);
	await assert.rejects(reader.readChunk(reader.chunkCount), /chunk index/iu);
	const controller = new AbortController();
	const reason = new Error('cancel linked AIFF read');
	controller.abort(reason);
	await assert.rejects(reader.readChunk(0, { signal: controller.signal }), reason);
});
