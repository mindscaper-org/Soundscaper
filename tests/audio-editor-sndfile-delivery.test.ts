/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { MEDIA_EXPORT_FORMATS, normalizeMediaExportSettings } from '../src/common/editor/media-export.js';
import { isBrowserAudioExportFormat } from '../src/common/editor/browser-audio-export-capabilities.ts';
import { SNDFILE_EXPORT_FORMATS, SNDFILE_EXPORT_IDS, sndfileExportWord, sndfileFixedSampleRate, sndfileMaximumChannels, sndfileRepresentableRate } from '../src/common/editor/sndfile-formats.ts';
import { sndfilePcmContainerMimeType } from '../src/common/editor/sndfile-pcm-input.ts';
import createSndfileModule from '../src/common/editor/sndfile/native/sndfile-codec.mjs';

test('raw PCM and CAF reach the shared export registry, with strict format settings', () => {
	for (const format of ['raw', 'caf'] as const) {
		assert.equal(isBrowserAudioExportFormat(MEDIA_EXPORT_FORMATS[format]), true);
		assert.equal(normalizeMediaExportSettings(format, { sampleFormat: 'float64' }).sampleFormat, 'float64');
	}
	assert.equal(normalizeMediaExportSettings('raw').byteOrder, 'little');
	assert(normalizeMediaExportSettings('htk', { sampleRate: 384_000 }).sampleRate <= 384_000);
	assert.equal(normalizeMediaExportSettings('voc', { sampleRate: 48_000, sampleFormat: 'uint8' }).sampleRate, 47_994);
	assert.throws(() => normalizeMediaExportSettings('raw', { byteOrder: 'native' }), /byte order/i);
	assert.throws(() => normalizeMediaExportSettings('sd2'), /Unsupported export format/);
});

test('the shipped codec writes headerless big-endian samples and round-trips them through CAF', async () => {
	Object.defineProperty(globalThis, 'self', { configurable: true, value: { location: { href: import.meta.url } } });
	try {
		const wasmBinary = await readFile(new URL('../src/common/editor/sndfile/native/sndfile-codec.wasm', import.meta.url));
		let source = Buffer.from([0x00, 0x40, 0x00, 0xc0]);
		const destination = Buffer.alloc(16 * 1024);
		const module = await createSndfileModule({ wasmBinary, readSource(target, offset) {
			return source.copy(target, 0, offset, offset + target.byteLength);
		}, writeOutput(bytes, offset) {
			return Buffer.from(bytes).copy(destination, offset);
		} });
		const rawLittle = sndfileExportWord('raw', 'int16', 'little');
		const rawBig = sndfileExportWord('raw', 'int16', 'big');
		const caf = sndfileExportWord('caf', 'float32');
		assert.equal(module._scsnd_transcode(source.length, rawLittle, 48_000, 1, rawBig, destination.length), 4);
		assert.deepEqual([...destination.subarray(0, 4)], [0x40, 0x00, 0xc0, 0x00]);
		source = Buffer.from(destination.subarray(0, 4));
		const bytes = module._scsnd_transcode(source.length, rawBig, 48_000, 1, caf, destination.length);
		assert(bytes > 0);
		assert.equal(sndfilePcmContainerMimeType(destination.subarray(0, 12), bytes), 'audio/x-caf');
		source = Buffer.from(destination.subarray(0, bytes));
		assert.equal(module._scsnd_transcode(source.length, 0, 0, 0, rawLittle, destination.length), 4);
		assert.deepEqual([...destination.subarray(0, 4)], [0x00, 0x40, 0x00, 0xc0]);
	} finally { Reflect.deleteProperty(globalThis, 'self'); }
});

test('every advertised libsndfile encoding produces audio that the shipped decoder can reopen', async () => {
	Object.defineProperty(globalThis, 'self', { configurable: true, value: { location: { href: import.meta.url } } });
	try {
		const wasmBinary = await readFile(new URL('../src/common/editor/sndfile/native/sndfile-codec.wasm', import.meta.url));
		let source = Buffer.alloc(0);
		const destination = Buffer.alloc(512 * 1024);
		const codec = await createSndfileModule({ wasmBinary,
			readSource: (bytes, offset) => source.copy(bytes, 0, offset, offset + bytes.byteLength),
			writeOutput: (bytes, offset) => Buffer.from(bytes).copy(destination, offset),
		});
		const pcm16 = sndfileExportWord('raw', 'int16', 'little');
		for (const format of SNDFILE_EXPORT_IDS) {
			for (const sampleFormat of SNDFILE_EXPORT_FORMATS[format].sampleFormats) {
				const label = `${format} / ${sampleFormat}`;
				const channels = Math.min(2, sndfileMaximumChannels(format, sampleFormat));
				const sampleRate = sndfileFixedSampleRate(format, sampleFormat) ?? sndfileRepresentableRate(format, 48_000, sampleFormat, channels);
				const pcm = Buffer.alloc(10_024 * channels * 2);
				for (let offset = 0; offset < pcm.length; offset += 2) pcm.writeInt16LE(Math.round(10_000 * Math.sin(offset / 91)), offset);
				source = pcm;
				const word = sndfileExportWord(format, sampleFormat);
				const length = codec._scsnd_transcode(source.length, pcm16, sampleRate, channels, word, destination.length);
				assert(length > 0, label);
				source = Buffer.from(destination.subarray(0, length));
				if (format !== 'raw') {
					assert(sndfilePcmContainerMimeType(source.subarray(0, 12), length), label);
					assert.equal(codec._scsnd_open(length), 1, label);
					try {
						assert.equal(codec._scsnd_rate(), sampleRate, label);
						assert.equal(codec._scsnd_channels(), channels, label);
					} finally { codec._scsnd_close(); }
				}
				const decoded = codec._scsnd_transcode(length, format === 'raw' ? word : 0, sampleRate, channels, pcm16, destination.length);
				assert(decoded > pcm.length * 0.9, label);
				assert(destination.subarray(0, decoded).some(value => value > 0), label);
			}
		}
	} finally { Reflect.deleteProperty(globalThis, 'self'); }
});
