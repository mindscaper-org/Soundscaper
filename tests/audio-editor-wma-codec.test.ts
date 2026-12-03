/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { openWmaDecodeSession, openWmaEncodeSession } from '../src/common/editor/wma/wma-codec.ts';
import { inspectWmaAsfHeader } from '../src/common/editor/wma/wma-asf.ts';
import { validateWmaOutputBytes } from '../src/common/editor/wma/wma-output-validation.ts';
import { validateWmaExportProfile } from '../src/common/editor/wma/wma-export-profile.ts';
import { prepareWmaImportDecoder } from '../src/common/editor/wma/wma-import-decoder.ts';
import { inspectLegacyAudioImportFormat } from '../src/common/editor/legacy-audio/legacy-audio-import-admission.ts';
import { ASF_FILE_PROPERTIES } from '../src/common/editor/asf-header.ts';

const payload = () => readFile(new URL('../src/common/editor/wma/wma.wasm', import.meta.url));

test('WMA export only admits the shared Standard CBR settings', () => {
	for (const sampleRate of [44_100, 48_000]) {
		for (const channelCount of [1, 2]) {
			for (const bitrateKbps of [64, 96, 128, 160, 192]) {
				assert.doesNotThrow(() => validateWmaExportProfile(sampleRate, channelCount, bitrateKbps));
			}
		}
	}
	assert.throws(() => validateWmaExportProfile(96_000, 2, 128), RangeError);
	assert.throws(() => validateWmaExportProfile(48_000, 6, 128), RangeError);
	assert.throws(() => validateWmaExportProfile(48_000, 2, 320), RangeError);
});

test('WMA session writes a seekable ASF file with a final header and decodes finite stereo PCM', async () => {
	const sampleRate = 48_000;
	const frameCount = sampleRate;
	const encoder = await openWmaEncodeSession({ frameCount, sampleRate, channelCount: 2, bitrateKbps: 128 }, payload);
	const parts = [];
	try {
		for (let offset = 0; offset < frameCount; offset += 4000) {
			const frames = Math.min(4000, frameCount - offset);
			const pcm = Float32Array.from({ length: frames * 2 }, (_, index) =>
				0.2 * Math.sin((offset + (index >> 1)) * (index % 2 ? 880 : 440) * 2 * Math.PI / sampleRate));
			parts.push(encoder.write(new Uint8Array(pcm.buffer), frames));
		}
		const final = encoder.finish();
		const data = Buffer.concat([...parts, final.bytes]);
		data.set(final.prefixPatch, 0);
		const header = inspectWmaAsfHeader(data, data.byteLength);
		assert.equal(header.tag, 0x161);
		assert.equal(header.channelCount, 2);
		assert.equal(header.sampleRate, sampleRate);
		const inconsistentPackets = Buffer.from(data);
		const dataOffset = Number(data.readBigUInt64LE(16));
		inconsistentPackets.writeBigUInt64LE(0n, dataOffset + 40);
		assert.throws(() => validateWmaOutputBytes(inconsistentPackets, data.length, { frameCount, sampleRate, channelCount: 2 }), /ASF/i);
		const decoder = await openWmaDecodeSession(data.byteLength, (offset, length) => data.subarray(offset, offset + length), payload);
		try {
			assert.equal(decoder.sampleRate, sampleRate);
			assert.equal(decoder.channelCount, 2);
			let decoded = 0;
			let peak = 0;
			for (let pcm = decoder.read(); pcm; pcm = decoder.read()) {
				assert.ok(pcm.every(Number.isFinite));
				for (const sample of pcm) peak = Math.max(peak, Math.abs(sample));
				decoded += pcm.length / 2;
			}
			assert.equal(decoded, (Math.ceil(frameCount / 2048) + 1) * 2048);
			assert.ok(peak >= 0.1 && peak < 0.6, `peak ${peak}`);
		} finally { decoder.close(); }
		assert.throws(() => inspectWmaAsfHeader(data.subarray(0, 100), data.byteLength), /ASF/i);
		const stream = data.indexOf(Buffer.from('9107dcb7b7a9cf118ee600c00c205365', 'hex'));
		assert.ok(stream >= 0);
		const read = (offset: number, length: number) => data.subarray(offset, offset + length);
		const unexpectedPayload = () => Promise.reject(new Error('Unexpected WASM load'));
		const probe = () => new File([Uint8Array.from(data)], 'Recording.wma');
		assert.equal(await inspectLegacyAudioImportFormat(probe()), null);
		data.writeUInt16LE(0x162, stream + 78);
		await assert.rejects(openWmaDecodeSession(data.byteLength, read, unexpectedPayload), /WMA Professional/);
		assert.equal(await inspectLegacyAudioImportFormat(probe()), 'wma-pro');
		assert.equal(await inspectLegacyAudioImportFormat(probe(), { desktop: true }), 'wma-pro');
		data.writeUInt16LE(data.readUInt16LE(stream + 72) | 0x8000, stream + 72);
		await assert.rejects(openWmaDecodeSession(data.byteLength, read, unexpectedPayload), /Protected WMA/);
		assert.equal(await inspectLegacyAudioImportFormat(probe()), null);
	} finally { encoder.close(); }
});

test('WMA exports retain audio even when the selection is shorter than one codec block', async () => {
	const frameCount = 1024;
	const encoder = await openWmaEncodeSession({ frameCount, sampleRate: 48_000, channelCount: 1, bitrateKbps: 96 }, payload);
	let file: Uint8Array;
	try {
		const pcm = Float32Array.from({ length: frameCount }, (_, index) => .2 * Math.sin(index / 16));
		const header = encoder.write(new Uint8Array(pcm.buffer), frameCount);
		const final = encoder.finish();
		file = Buffer.concat([header, final.bytes]);
		file.set(final.prefixPatch);
	} finally { encoder.close(); }
	const decoder = await openWmaDecodeSession(file.length, (offset, length) => file.subarray(offset, offset + length), payload);
	try {
		const pcm = decoder.read();
		assert.ok(pcm && pcm.length >= frameCount && pcm.some(sample => Math.abs(sample) > .1));
	} finally { decoder.close(); }
});

test('finalized WMA duration admits timestamp rounding and rejects a missing overlap block', async () => {
	for (const sampleRate of [44_100, 48_000]) {
		const expected = { frameCount: 4097, sampleRate, channelCount: 1 };
		const encoder = await openWmaEncodeSession({ ...expected, bitrateKbps: 96 }, payload);
		try {
			const header = encoder.write(new Uint8Array(expected.frameCount * 4), expected.frameCount);
			const final = encoder.finish();
			const file = Buffer.concat([header, final.bytes]);
			file.set(final.prefixPatch);
			validateWmaOutputBytes(file, file.length, expected);
			const properties = file.indexOf(Buffer.from(ASF_FILE_PROPERTIES, 'hex'));
			assert.ok(properties >= 0);
			const durationField = properties + 64;
			const blockDuration = BigInt(Math.round(2048 * 10_000_000 / sampleRate));
			file.writeBigUInt64LE(file.readBigUInt64LE(durationField) - blockDuration, durationField);
			assert.throws(() => validateWmaOutputBytes(file, file.length, expected), /requested audio geometry/u);
		} finally { encoder.close(); }
	}
});

test('browser WMA import reuses decoded blocks within its cache bound and reopens larger streams', async () => {
	const sampleRate = 48_000;
	const channelCount = 2;
	const pcm = Float32Array.from({ length: 16_384 * channelCount }, (_, index) => 0.2 * Math.sin(index / 15));
	for (const { seconds, expectedOpens } of [{ seconds: 2, expectedOpens: 1 }, { seconds: 90, expectedOpens: 2 }]) {
		const frameCount = seconds * sampleRate;
		const encoder = await openWmaEncodeSession({ frameCount, sampleRate, channelCount, bitrateKbps: 128 }, payload);
		let file: Buffer;
		try {
			const parts: Uint8Array[] = [];
			for (let offset = 0; offset < frameCount; offset += 16_384) {
				const frames = Math.min(16_384, frameCount - offset);
				parts.push(encoder.write(new Uint8Array(pcm.buffer, 0, frames * channelCount * 4), frames));
			}
			const final = encoder.finish();
			file = Buffer.concat([...parts, final.bytes]);
			file.set(final.prefixPatch);
		} finally { encoder.close(); }
		let opens = 0;
		const open = async () => {
			opens++;
			return openWmaDecodeSession(file.length, (offset, length) => file.subarray(offset, offset + length), payload);
		};
		const expected = readPcm(await open());
		opens = 0;
		const decoder = await prepareWmaImportDecoder(open);
		assert.equal(decoder.durationSeconds, expected.frames / sampleRate);
		assert.deepEqual(readPcm(decoder), expected);
		assert.equal(opens, expectedOpens);
	}

	function readPcm(decoder: Awaited<ReturnType<typeof openWmaDecodeSession>>) {
		const hash = createHash('sha256');
		let frames = 0;
		try {
			for (let block = decoder.read(); block; block = decoder.read()) {
				frames += block.length / decoder.channelCount;
				hash.update(new Uint8Array(block.buffer, block.byteOffset, block.byteLength));
				structuredClone(block, { transfer: [block.buffer] });
			}
			return { frames, hash: hash.digest('hex') };
		} finally { decoder.close(); }
	}
});
