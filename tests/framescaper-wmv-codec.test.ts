/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { openBundledVideoEncodeSession } from '../src/common/editor/wmv/wmv-codec.ts';
import { validateWmvAsf } from '../src/common/editor/wmv/wmv-asf.ts';
import { transcodeLegacyVideo } from '../src/common/editor/wmv/legacy-video-codec.ts';
import { demuxVideoTiming } from '../src/common/editor/video-timing-demux.ts';

const payload = () => readFile(new URL('../src/common/editor/wmv/wmv.wasm', import.meta.url));

for (const format of ['wmv7', 'wmv8'] as const) {
	test(`${format} encodes a finalized ASF file with the exact picture geometry and optional WMA track`, async () => {
		const width = 64, height = 48, frameCount = 8;
		const frameRate = { num: 30_000, den: 1001 };
		const sampleRate = 48_000;
		const channelCount = format === 'wmv8' ? 2 : 0;
		const audioFrames = channelCount ? Math.round(frameCount * frameRate.den * sampleRate / frameRate.num) : 0;
		const profile = { format, width, height, frameRate, frameCount, quality: 'balanced' as const };
		const encode = await openBundledVideoEncodeSession({ ...profile, sampleRate: channelCount ? sampleRate : 0, channelCount, audioFrames }, payload);
		const chunks = [];
		try {
			let audioOffset = 0;
			for (let index = 0; index < frameCount; index++) {
				const bytes = new Uint8Array(width * height * 4);
				for (let pixel = 0; pixel < bytes.length; pixel += 4) {
					bytes.set([64 + index * 16, 200, pixel % 131, 255], pixel);
				}
				chunks.push(encode.video(bytes));
				if (channelCount) {
					const end = Math.round((index + 1) * audioFrames / frameCount);
					const audio = Float32Array.from({ length: (end - audioOffset) * channelCount }, (_, at) =>
						Math.sin((audioOffset + at / channelCount) / 18) * 0.25);
					chunks.push(encode.audio(new Uint8Array(audio.buffer)));
					audioOffset = end;
				}
			}
			const final = encode.finish();
			const output = Buffer.concat([...chunks, final.bytes]);
			output.set(final.prefix);
			assert.ok(output.byteLength > 3_000);
			const expected = { ...profile, channelCount, sampleRate: channelCount ? sampleRate : 0 };
			validateWmvAsf(output, output.byteLength, expected);
			const imported = await demuxVideoTiming(await transcodeLegacyVideo(output, payload));
			assert.equal(imported.presentationTicks.length, frameCount);
			assert.throws(() => validateWmvAsf(output.subarray(0, 100), output.byteLength, profile), /ASF/);
			const streamGuid = Buffer.from('9107dcb7b7a9cf118ee600c00c205365', 'hex');
			const stream = output.indexOf(streamGuid);
			assert.ok(stream >= 0);
			if (channelCount) {
				const second = output.indexOf(streamGuid, stream + 16);
				assert.ok(second > stream);
				output.writeUInt16LE(output.readUInt16LE(stream + 72), second + 72);
			} else output.writeUInt16LE(0, stream + 72);
			assert.throws(() => validateWmvAsf(output, output.byteLength, expected), /ASF/);
		} finally { encode.close(); }
	});
}

test('WMV refuses unsupported audio, picture geometry and changed payload bytes', async () => {
	const request = {
		format: 'wmv8' as const, width: 96, height: 54, frameRate: { num: 30, den: 1 }, frameCount: 2,
		quality: 'balanced' as const, channelCount: 0, sampleRate: 0, audioFrames: 0,
	};
	await assert.rejects(openBundledVideoEncodeSession({ ...request, width: 1920 }, payload), /dimensions/);
	await assert.rejects(openBundledVideoEncodeSession({ ...request, channelCount: 6, sampleRate: 48000, audioFrames: 1 }, payload), /mono or stereo/);
	await assert.rejects(openBundledVideoEncodeSession(request, async () => {
		const bytes = await payload();
		bytes[32] = bytes[32]! ^ 1;
		return bytes;
	}), /authentication/);
});

test('WMV refuses a payload of the wrong length before hashing it', async (context) => {
	const digest = context.mock.method(crypto.subtle, 'digest');
	const request = {
		format: 'wmv8' as const, width: 96, height: 54, frameRate: { num: 30, den: 1 }, frameCount: 2,
		quality: 'balanced' as const, channelCount: 0, sampleRate: 0, audioFrames: 0,
	};
	await assert.rejects(openBundledVideoEncodeSession(request, async () => new Uint8Array(3)), /authentication/i);
	assert.equal(digest.mock.callCount(), 0);
});

test('a failed native PCM packet cannot be retried on partially written encoder state', async () => {
	const encode = await openBundledVideoEncodeSession({
		format: 'wmv8', width: 64, height: 48, frameRate: { num: 25, den: 1 }, frameCount: 1,
		channelCount: 1, sampleRate: 48_000, audioFrames: 1920, quality: 'balanced',
	}, payload);
	try {
		const bad = new Float32Array(1920);
		bad[1919] = NaN;
		assert.throws(() => encode.audio(new Uint8Array(bad.buffer)), /could not write audio/i);
		assert.throws(() => encode.audio(new Uint8Array(1920 * 4)), /closed/i);
	} finally { encode.close(); }
});
