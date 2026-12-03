/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { transcodeLegacyVideo } from '../src/common/editor/wmv/legacy-video-codec.ts';
import { demuxVideoTiming } from '../src/common/editor/video-timing-demux.ts';
import { normalizeVideoSourceCharacteristics } from '../src/common/editor/video-source-characteristics.ts';
import { LEGACY_VIDEO_DELIVERIES, type LegacyVideoDelivery } from '../src/common/editor/wmv/legacy-video-delivery.ts';
import { validateLegacyVideoOutput } from '../src/common/editor/wmv/legacy-video-output.ts';
import { openBundledVideoEncodeSession } from '../src/common/editor/wmv/wmv-codec.ts';

const payload = () => readFile(new URL('../src/common/editor/wmv/wmv.wasm', import.meta.url));

test('legacy MPEG-2 import produces a timed editing WebM', async () => {
	const fixture = new URL('../native/framescaper-media-host/tests/fixtures/interlaced-64x64-25fps-12frames.m2v.b64', import.meta.url);
	const bytes = Buffer.from(await readFile(fixture, 'utf8'), 'base64');
	const output = await transcodeLegacyVideo(bytes, payload);
	const timing = await demuxVideoTiming(output);
	assert.equal(output.type, 'video/webm');
	assert.equal(timing.presentationTicks.length, 12);
	assert.deepEqual(timing.nominalRate, { num: 25, den: 1 });
});

test('legacy video import rejects unrecognized media', async () => {
	await assert.rejects(transcodeLegacyVideo(new Uint8Array(1024), payload), /legacy video/i);
});

for (const format of Object.keys(LEGACY_VIDEO_DELIVERIES) as LegacyVideoDelivery[]) {
	test(`${format} encodes and reimports a complete picture stream`, async () => {
		const descriptor = LEGACY_VIDEO_DELIVERIES[format];
		const cif = format === 'h261' || format === 'h263';
		const width = cif ? 352 : format === 'dv' ? 720 : 64;
		const height = cif ? 288 : format === 'dv' ? 576 : 48;
		const frameRate = cif ? { num: 30_000, den: 1001 } : { num: 25, den: 1 };
		const frameCount = 8;
		const channelCount = descriptor.audioCodec ? 2 : 0;
		const sampleRate = channelCount ? 48_000 : 0;
		const audioFrames = Math.round(frameCount * sampleRate * frameRate.den / frameRate.num);
		const encode = await openBundledVideoEncodeSession({
			format, width, height, frameRate, frameCount, sampleRate, channelCount, audioFrames, quality: 'balanced',
		}, payload);
		const chunks = [];
		let audioAt = 0;
		try {
			for (let index = 0; index < frameCount; index++) {
				const rgba = new Uint8Array(width * height * 4);
				for (let pixel = 0; pixel < rgba.length; pixel += 4) rgba.set([index * 24, 200, pixel % 131, 255], pixel);
				chunks.push(encode.video(rgba));
				if (channelCount) {
					const end = Math.round((index + 1) * audioFrames / frameCount);
					const audio = Float32Array.from({ length: (end - audioAt) * channelCount }, (_, at) =>
						Math.sin((audioAt + at / channelCount) / 18) * 0.25);
					chunks.push(encode.audio(new Uint8Array(audio.buffer)));
					audioAt = end;
				}
			}
			const final = encode.finish();
			const output = Buffer.concat([...chunks, final.bytes]);
			output.set(final.prefix);
			validateLegacyVideoOutput(output.subarray(0, 64), output.byteLength, format);
			const timing = await demuxVideoTiming(await transcodeLegacyVideo(output, payload));
			const picture = normalizeVideoSourceCharacteristics(timing.characteristics);
			assert.equal(timing.presentationTicks.length, frameCount);
			assert.deepEqual([picture.codedWidth, picture.codedHeight], [width, height]);
			assert.equal(picture.audioStreams?.length, channelCount ? 1 : 0);
			if (format === 'mpeg4-visual') {
				const pictureOnly = await demuxVideoTiming(await transcodeLegacyVideo(output, payload, true));
				assert.equal(pictureOnly.presentationTicks.length, frameCount);
				assert.deepEqual(normalizeVideoSourceCharacteristics(pictureOnly.characteristics).audioStreams, []);
			}
		} finally { encode.close(); }
	});
}
