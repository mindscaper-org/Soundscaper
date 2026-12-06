/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { aacLcM4a48_000Fixture, alacM4a48_000Fixture } from './helpers/os-audio-codec-fixtures.ts';
import { referenceAlacPcm16 } from './helpers/alac-reference.ts';
import { readAlacM4a } from '../src/common/editor/sndfile/alac-m4a-reader.ts';
import { prepareAlacDeliveryInput } from '../src/common/editor/sndfile/alac-delivery-input.ts';
import { alacCodedChannelOrder, reorderAlacPcmWords, restoreAlacPcmChannelOrder } from '../src/common/editor/sndfile/alac-channel-order.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { openStagedSndfileImport } from '../src/common/editor/sndfile/stage-sndfile-import.ts';
import { alacCafHeader, ALAC_CAF_MIME_TYPE, buildAlacCaf } from '../src/common/editor/sndfile/alac-caf.ts';
import { muxAlacM4a } from '../src/common/editor/sndfile/alac-m4a-writer.ts';
import { sndfileExportWord } from '../src/common/editor/sndfile-formats.ts';
import createSndfileModule from '../src/common/editor/sndfile/native/sndfile-codec.mjs';

const frames = 4800;
const channels = 2;
const rawWord = sndfileExportWord('raw', 'int16', 'little');
const scope = globalThis as unknown as { self?: typeof globalThis; location?: URL };
scope.self ??= globalThis;
scope.location ??= new URL(import.meta.url);

async function transcode(source: Uint8Array, from: number, to: number, sampleRate = 48_000, channelCount = channels): Promise<Uint8Array<ArrayBuffer>> {
	const output = Buffer.alloc(512 * 1024);
	const wasmBinary = await readFile(new URL('../src/common/editor/sndfile/native/sndfile-codec.wasm', import.meta.url));
	const module = await createSndfileModule({ wasmBinary,
		readSource: (target, offset) => Buffer.from(source.buffer, source.byteOffset, source.byteLength).copy(target, 0, offset, offset + target.byteLength),
		writeOutput: (bytes, offset) => Buffer.from(bytes).copy(output, offset),
	});
	const length = module._scsnd_transcode(source.length, from, sampleRate, channelCount, to, output.length);
	assert.ok(length > 0);
	return Uint8Array.from(output.subarray(0, length));
}

test('remuxes foreign M4A ALAC to CAF without altering the exact decoded samples', async () => {
	const bytes = alacM4a48_000Fixture();
	const file = new Blob([Uint8Array.from(bytes)]);
	const movie = await readAlacM4a(file);
	assert.ok(movie);
	assert.equal(movie.configuration.sampleRate, 48_000);
	assert.equal(movie.frameCount, frames);
	const caf = buildAlacCaf(movie, file);
	const decoded = await transcode(new Uint8Array(await caf.arrayBuffer()), 0, rawWord);
	assert.equal(decoded.length, frames * channels * 2);
	assert.deepEqual(decoded, await referenceAlacPcm16(bytes));
});

test('writes an M4A Apple Lossless track that FFmpeg decodes exactly, including its partial final packet', async () => {
	const source = Buffer.alloc(frames * channels * 2);
	for (let index = 0; index < frames * channels; index++) source.writeInt16LE(Math.round(18000 * Math.sin(index / 52.3)), index * 2);
	for (const rate of [44_100, 96_000]) {
		const caf = await transcode(source, rawWord, sndfileExportWord('caf', 'alac24'), rate);
		const m4a = await muxAlacM4a(new Blob([caf]));
		const bytes = new Uint8Array(await m4a.arrayBuffer());
		assert.equal(m4a.type, 'audio/mp4');
		const movie = await readAlacM4a(m4a);
		assert.ok(movie);
		assert.equal(movie.configuration.bitDepth, 24);
		assert.equal(movie.configuration.sampleRate, rate);
		assert.equal(movie.frameCount, frames);
		assert.deepEqual(await referenceAlacPcm16(bytes), Uint8Array.from(source));
	}
});

test('all four M4A ALAC bit depths retain eight-channel speaker order in independent decoding', async () => {
	const channelCount = 8, frameCount = 8311;
	const source = Buffer.alloc(frameCount * channelCount * 2);
	const planes = Array.from({ length: channelCount }, (_, channel) => Float32Array.from({ length: frameCount }, (_, frame) => {
		const sample = Math.round(18_000 * Math.sin(frame / (50 + channel * 7.1) + channel)) || 0;
		source.writeInt16LE(sample, (frame * channelCount + channel) * 2);
		return sample / 32768;
	}));
	const wav = encodeWav(planes, { sampleRate: 48_000, bitDepth: 32, float: true });
	const staging = await prepareAlacDeliveryInput(new Blob([Uint8Array.from(wav)]));
	assert.ok(staging.inputFormat && staging.inputChannelOrder);
	const raw = new Uint8Array(await staging.input.arrayBuffer());
	reorderAlacPcmWords(raw, staging.inputChannelOrder);
	for (const depth of [16, 20, 24, 32]) {
		const caf = await transcode(raw, staging.inputFormat.word, sndfileExportWord('caf', `alac${depth}`), 48_000, channelCount);
		const m4a = await muxAlacM4a(new Blob([caf]));
		const movie = await readAlacM4a(m4a);
		assert.ok(movie);
		assert.equal(movie.configuration.bitDepth, depth);
		assert.deepEqual(await referenceAlacPcm16(new Uint8Array(await m4a.arrayBuffer())), Uint8Array.from(source));
		const input = new Uint8Array(await buildAlacCaf(movie, m4a).arrayBuffer());
		const coded = new Int16Array((await transcode(input, 0, rawWord, 48_000, channelCount)).buffer);
		const decodedPlanes = Array.from({ length: channelCount }, (_, channel) =>
			Float32Array.from({ length: frameCount }, (_, frame) => coded[frame * channelCount + channel]! / 32768));
		assert.deepEqual(restoreAlacPcmChannelOrder(decodedPlanes, alacCodedChannelOrder(channelCount)!), planes);
	}
});

test('reads an authored sample-accurate trim without changing the retained frame extent', async () => {
	const file = Buffer.from(alacM4a48_000Fixture());
	const edit = file.indexOf('elst');
	assert.ok(edit > 0);
	file.writeUInt32BE(80, edit + 12);
	file.writeUInt32BE(480, edit + 16);
	const movie = await readAlacM4a(new Blob([file]));
	assert.equal(movie?.frameCount, 4800);
	assert.deepEqual(movie.presentation, { start: 480, length: 3840 });
});

test('desktop range staging copies the selected Apple Lossless packets without fetching unrelated container bytes', async () => {
	const original = new Blob([Uint8Array.from(alacM4a48_000Fixture())]);
	const trailing = Buffer.alloc(2 * 1024 ** 2);
	trailing.writeUInt32BE(trailing.length, 0);
	trailing.write('free', 4);
	const file = new Blob([original, trailing]);
	const reads: [number, number][] = [];
	class RangeFile extends Blob {
		override get size() { return file.size; }
		override slice(start = 0, end = file.size) {
			reads.push([start, end]);
			return file.slice(start, end);
		}
	}
	const source = new RangeFile();
	const movie = await readAlacM4a(source);
	assert.ok(movie);
	reads.length = 0;
	await openStagedSndfileImport(source, ALAC_CAF_MIME_TYPE, new AbortController().signal, async staged => {
		assert.deepEqual(await staged.bytes(), await buildAlacCaf(movie, original).bytes());
		return null;
	}, movie.ranges, alacCafHeader(movie));
	assert.deepEqual(reads, movie.ranges.map(({ start, end }) => [start, end]));
});

test('leaves AAC to its existing importer and rejects ALAC offsets outside media data', async () => {
	assert.equal(await readAlacM4a(new Blob([Uint8Array.from(aacLcM4a48_000Fixture())])), null);
	const bad = Buffer.from(alacM4a48_000Fixture());
	const offsets = bad.indexOf('stco');
	assert.ok(offsets > 0);
	bad.writeUInt32BE(0, offsets + 12);
	await assert.rejects(readAlacM4a(new Blob([bad])), /Apple Lossless/);
});
