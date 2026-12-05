/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { openG711WaveEncoder } from '../src/common/editor/legacy-audio/g711-wave-encoder.ts';
import { openLegacyAudioDecoder, openLegacyAudioEncoder } from '../src/common/editor/legacy-audio/legacy-audio-codec.ts';
import { validateLegacyAudioExportProfile, type LegacyAudioExportFormat } from '../src/common/editor/legacy-audio/legacy-audio-profile.ts';
import { nativeMpegLayerOneFixture } from './helpers/native-mpeg-layer-one-fixture.ts';
import { nativeApeFixture } from './helpers/native-ape-fixture.ts';

const payload = readFile(new URL('../src/common/editor/legacy-audio/legacy-audio.wasm', import.meta.url));
const load = () => payload;

test('Monkey’s Audio decodes the original PCM and rejects a corrupt frame checksum', async () => {
	const { file, channels } = nativeApeFixture();
	const bytes = Buffer.from(await file.arrayBuffer());
	const expected = new Float32Array(4800 * 2);
	for (let frame = 0; frame < 4800; frame++) {
		expected[2 * frame] = channels[0]![frame]!;
		expected[2 * frame + 1] = channels[1]![frame]!;
	}
	assert.deepEqual(await decodeFixture('ape', bytes), expected);
	const id3 = Buffer.from([73, 68, 51, 3, 0, 0, 0, 0, 0, 0]);
	assert.deepEqual(await decodeFixture('ape', Buffer.concat([id3, bytes])), expected);
	const firstPacket = bytes.readUInt32LE(76);
	bytes[firstPacket] = bytes[firstPacket]! ^ 1;
	await assert.rejects(decodeFixture('ape', bytes), /refused|invalid PCM/u);
});

const profiles = [
	['eac3', 48000, 6, 448], ['mlp', 96000, 2, 0], ['truehd', 48000, 1, 0],
	['dts', 48000, 6, 768], ['aptx', 48000, 2, 192], ['aptx-hd', 48000, 2, 288],
	['g722', 16000, 1, 64], ['g723-1', 8000, 1, 6.3], ['g726', 8000, 1, 32], ['g726le', 8000, 1, 32],
	['mp2', 24000, 2, 128], ['ac3', 44100, 2, 192], ['aac', 48000, 2, 128],
] as const satisfies readonly (readonly [LegacyAudioExportFormat, number, number, number])[];

for (const [format, sampleRate, channelCount, bitrateKbps] of profiles) {
	test(`${format} encodes bounded PCM blocks and decodes the resulting file`, async () => {
		const frameCount = Math.floor(sampleRate / 5) + 1;
		const encoder = await openLegacyAudioEncoder({ format, sampleRate, channelCount, bitrateKbps, frameCount }, load);
		const input = new Float32Array(frameCount * channelCount);
		for (let frame = 0; frame < frameCount; frame++) {
			for (let channel = 0; channel < channelCount; channel++) {
				input[frame * channelCount + channel] = Math.sin(frame * (channel + 1) * 0.11) / 4;
			}
		}
		const output: Uint8Array[] = [];
		try {
			const bytes = new Uint8Array(input.buffer);
			for (let offset = 0; offset < frameCount; offset += 997) {
				const frames = Math.min(997, frameCount - offset);
				output.push(encoder.write(bytes.subarray(offset * channelCount * 4, (offset + frames) * channelCount * 4), frames));
			}
			output.push(encoder.finish());
			assert.throws(() => encoder.finish());
		} finally { encoder.close(); }
		const bytes = Buffer.concat(output);
		assert.ok(bytes.length > 10);
		const decoder = await openLegacyAudioDecoder(bytes.length, format === 'mp2' ? 'mpeg-audio' : format,
			(offset, length) => bytes.subarray(offset, offset + length), load);
		try {
			assert.equal(decoder.sampleRate, sampleRate);
			assert.equal(decoder.channelCount, channelCount);
			let count = 0;
			let energy = 0;
			for (let pcm = decoder.read(); pcm; pcm = decoder.read()) {
				count += pcm.length / channelCount;
				for (const sample of pcm) energy += sample ** 2;
			}
			assert.ok(count >= frameCount && count < frameCount + 4000, String(count));
			assert.ok(energy > 1, String(energy));
		} finally { decoder.close(); }
	});
}

test('rejects invalid settings and refuses a changed payload before opening', async () => {
	assert.throws(() => validateLegacyAudioExportProfile('aptx', 44100, 2, 176.4));
	assert.throws(() => validateLegacyAudioExportProfile('eac3', 48000, 8, 448));
	await assert.rejects(() => openLegacyAudioDecoder(20, 'g722', () => new Uint8Array(20),
		() => Promise.resolve(new Uint8Array(16))), /authentication/);
});

for (const [format, sampleRate, frames, expectedFrames] of [
	['mlp', 48_000, 17, 640],
	['truehd', 96_000, 17, 1280],
] as const) {
	test(`${format} preserves the original 24-bit values through its initial restart group`, async () => {
		const samples = Float32Array.from({ length: frames }, (_, index) => index % 2 ? -0.75 : 0.75);
		const bytes = await encodeFixture(format, sampleRate, 0, samples);
		const pcm = await decodeFixture(format, bytes);
		assert.equal(pcm.length, expectedFrames);
		assert.deepEqual(pcm.subarray(0, frames), samples);
		assert.ok(pcm.subarray(frames).every(value => value === 0));
	});
}

for (const [format, rate, bitrate, length, decodedFrames] of [
	['g722', 16_000, 64, 320, 342], ['mp2', 24_000, 96, 1152, 2304],
] as const) {
	test(`${format} preserves the tail through its encoder delay`, async () => {
		const pcm = new Float32Array(length);
		pcm.fill(0.75, length - 40);
		const bytes = await encodeFixture(format, rate, bitrate, pcm);
		const decoded = await decodeFixture(format === 'mp2' ? 'mpeg-audio' : format, bytes);
		assert.equal(decoded.length, decodedFrames);
		assert.ok(decoded.subarray(length).some(sample => Math.abs(sample) > 0.1));
	});
}

test('one complete MPEG Layer II access unit can be opened as a standalone file', async () => {
	const bytes = await encodeFixture('mp2', 24_000, 96, new Float32Array(17).fill(0.25));
	assert.equal(bytes.byteLength, 576);
	assert.equal((await decodeFixture('mpeg-audio', bytes)).length, 1152);
	await assert.rejects(() => decodeFixture('mpeg-audio', bytes.subarray(0, -1)));
});

async function encodeFixture(format: LegacyAudioExportFormat, sampleRate: number, bitrateKbps: number, pcm: Float32Array) {
	const encoder = await openLegacyAudioEncoder({ format, sampleRate, channelCount: 1, bitrateKbps, frameCount: pcm.length }, load);
	try { return Buffer.concat([encoder.write(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), pcm.length), encoder.finish()]); }
	finally { encoder.close(); }
}

async function decodeFixture(format: Parameters<typeof openLegacyAudioDecoder>[1], bytes: Uint8Array) {
	const decoder = await openLegacyAudioDecoder(bytes.length, format, (offset, length) => bytes.subarray(offset, offset + length), load);
	const pcm: number[] = [];
	try {
		for (let block = decoder.read(); block; block = decoder.read()) for (const sample of block) pcm.push(sample);
	} finally { decoder.close(); }
	return Float32Array.from(pcm);
}

test('MPEG Layer I retains the first stereo packet when the coding mode changes', async () => {
	const { file, channels } = nativeMpegLayerOneFixture();
	const bytes = new Uint8Array(await file.arrayBuffer());
	const decoder = await openLegacyAudioDecoder(bytes.length, 'mpeg-audio',
		(offset, length) => bytes.subarray(offset, offset + length), load);
	try {
		assert.equal(decoder.sampleRate, 32_000);
		assert.equal(decoder.channelCount, 2);
		let position = 0;
		for (let pcm = decoder.read(); pcm; pcm = decoder.read()) {
			for (let index = 0; index < pcm.length; index++) {
				const reference = channels[index % 2]?.[position + Math.floor(index / 2)];
				assert.ok(reference !== undefined && Math.abs(pcm[index]! - reference) < 0.00004);
			}
			position += pcm.length / 2;
		}
		assert.equal(position, 18_816);
	} finally { decoder.close(); }
});

for (const [format, tag, expected] of [
	['g711-alaw', 6, [0xd5, 0xaa, 0x2a]],
	['g711-mulaw', 7, [0xff, 0x80, 0x00]],
] as const) {
	test(`${format} writes standard companded WAVE including odd data padding`, async () => {
		const encoder = openG711WaveEncoder({ format, sampleRate: 8000, channelCount: 1, bitrateKbps: 64, frameCount: 3 });
		const pcm = new Float32Array([0, 1, -1]);
		const bytes = Buffer.concat([
			encoder.write(new Uint8Array(pcm.buffer, 0, 4), 1),
			encoder.write(new Uint8Array(pcm.buffer, 4), 2),
			encoder.finish(),
		]);
		encoder.close();
		assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
		assert.equal(bytes.readUInt32LE(4), bytes.length - 8);
		assert.equal(bytes.readUInt16LE(20), tag);
		assert.equal(bytes.readUInt32LE(46), 3);
		assert.equal(bytes.readUInt32LE(54), 3);
		assert.deepEqual([...bytes.subarray(58)], [...expected, 0]);
		const decoder = await openLegacyAudioDecoder(bytes.length, 'voice-wav',
			(offset, length) => bytes.subarray(offset, offset + length), load);
		try {
			assert.equal(decoder.sampleRate, 8000);
			const decoded = decoder.read()!;
			assert.equal(decoded.length, 3);
			assert.ok(Math.abs(decoded[0]!) < 0.001);
			assert.ok(decoded[1]! > 0.97);
			assert.ok(decoded[2]! < -0.97);
			assert.equal(decoder.read(), null);
		} finally { decoder.close(); }
	});
}
