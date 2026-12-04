/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { acceptsFile, mimeTypeForPath } from '../desktop/validation.js';
import { isImportFileName, isRexImportFile } from '../src/common/editor/import-file-extensions.ts';
import { openRexDecoder } from '../src/common/editor/rex/rex-decoder.ts';
import { legacyRexFixture } from './helpers/rex-import-fixture.ts';

const wasm = () => readFile(new URL('../src/common/editor/rex/rex.wasm', import.meta.url));
const stereo = () => readFile(new URL('./fixtures/rex/stereo-24.rx2', import.meta.url));

test('workspace and desktop audio pickers admit ReCycle loops case-insensitively', () => {
	for (const name of ['Loop.REX', 'Loop.rcy', 'Loop.Rx2', 'Loop.rex2']) {
		assert.equal(isImportFileName(name), true);
		for (const purpose of ['project', 'media', 'audio', 'audio-video']) assert.equal(acceptsFile(purpose, name), true);
		assert.equal(mimeTypeForPath(name), 'audio/x-rex');
	}
});

test('a ReCycle download keeps its decoder when only its MIME type identifies it', async () => {
	const downloaded = new File([await stereo()], 'download.bin', { type: 'audio/x-rex' });
	assert.equal(isRexImportFile(downloaded), true);
	assert.equal(isRexImportFile(new File([downloaded], 'download.bin', { type: 'audio/wav' })), false);
});

test('legacy REX places packed PCM slices at their authored beat positions', async () => {
	const decoder = await openRexDecoder(legacyRexFixture(), await wasm());
	try {
		assert.deepEqual([decoder.sampleRate, decoder.channelCount, decoder.frameCount], [8_000, 1, 4_000]);
		assert.deepEqual(decoder.loop, { format: 'rex', tempoBpm: 120, previewTempoBpm: 120, sliceFrames: [0, 2_000] });
		const pcm = decoder.read()!;
		assert.deepEqual([...pcm.subarray(0, 5)], [0.25, -0.25, 0.125, -0.125, 0]);
		assert.deepEqual([...pcm.subarray(1_999, 2_005)], [0, 0.5, -0.5, 0.0625, -0.0625, 0]);
		assert.equal(decoder.read(), null);
	} finally { decoder.close(); }
});

test('legacy REX omits the portion of a packed slice past the saved loop end', async () => {
	const decoder = await openRexDecoder(legacyRexFixture(6), await wasm());
	try {
		assert.deepEqual(decoder.loop.sliceFrames, [0, 2_000]);
		assert.deepEqual([...decoder.read()!.subarray(1_999, 2_005)], [0, 0.5, -0.5, 0, 0, 0]);
	} finally { decoder.close(); }
});

test('REX2 decodes lossless stereo PCM in source order at 24-bit precision', async () => {
	const decoder = await openRexDecoder(await stereo(), await wasm());
	try {
		assert.deepEqual([decoder.sampleRate, decoder.channelCount, decoder.frameCount], [8_000, 2, 4_000]);
		assert.deepEqual(decoder.loop, { format: 'rex2', tempoBpm: 120, previewTempoBpm: 120, sliceFrames: [0, 2_000] });
		const pcm = decoder.read()!;
		for (let frame = 0; frame < 4_000; frame++) {
			const left = (frame % 2_000 % 31 - 15) / 128;
			const right = -left + 1 / 8_388_608;
			assert.equal(pcm[frame * 2], frame < 2_000 ? left : right, `left frame ${frame}`);
			assert.equal(pcm[frame * 2 + 1], frame < 2_000 ? right : left, `right frame ${frame}`);
		}
		assert.equal(decoder.read(), null);
	} finally { decoder.close(); }
});

test('malformed ReCycle files fail before allocation and malformed DWOP cannot publish PCM', async () => {
	const bytes = await stereo();
	const payload = await wasm();
	await assert.rejects(openRexDecoder(bytes.subarray(0, -1), payload), /REX file/i);
	const excessive = Buffer.from(bytes);
	const sinf = excessive.indexOf('SINF') + 8;
	excessive.writeUInt32BE(0x10000000, sinf + 6);
	await assert.rejects(openRexDecoder(excessive, payload), /REX file/i);
	const legacy = legacyRexFixture();
	legacy.write('TEST', legacy.indexOf('APPL') + 8);
	await assert.rejects(openRexDecoder(legacy, payload), /REX file/i);
	const badAudio = Buffer.from(bytes);
	badAudio.fill(0, badAudio.indexOf('SDAT') + 8);
	await assert.rejects(openRexDecoder(badAudio, payload), /REX file/i);
	await assert.rejects(openRexDecoder(bytes, new Uint8Array(payload.length)), /codec.*integrity/i);
});

test('REX2 trims to saved loop locators and uses the meter denominator for source tempo', async () => {
	const bytes = await stereo();
	const sinf = bytes.indexOf('SINF') + 8;
	const global = bytes.indexOf('GLOB') + 8;
	bytes.writeUInt32BE(1_000, sinf + 10);
	bytes.writeUInt32BE(3_000, sinf + 14);
	bytes[global + 8] = 8;
	const decoder = await openRexDecoder(bytes, await wasm());
	try {
		assert.equal(decoder.frameCount, 2_000);
		assert.deepEqual(decoder.loop, { format: 'rex2', tempoBpm: 120, previewTempoBpm: 120, sliceFrames: [1_000] });
		const pcm = decoder.read()!;
		assert.equal(pcm[0], (1_000 % 31 - 15) / 128);
		assert.equal(pcm[2_000], 15 / 128 + 1 / 8_388_608);
	} finally { decoder.close(); }
});
