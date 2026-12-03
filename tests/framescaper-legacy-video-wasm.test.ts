/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { transcodeLegacyVideo } from '../src/common/editor/wmv/legacy-video-codec.ts';
import { demuxVideoTiming } from '../src/common/editor/video-timing-demux.ts';
import { normalizeVideoSourceCharacteristics } from '../src/common/editor/video-source-characteristics.ts';
import { LEGACY_VIDEO_DELIVERIES, type LegacyVideoDelivery } from '../src/common/editor/wmv/legacy-video-delivery.ts';
import { LEGACY_VIDEO_VERIFICATION_PREFIX_BYTES, validateLegacyVideoOutput } from '../src/common/editor/wmv/legacy-video-output.ts';
import { openBundledVideoEncodeSession } from '../src/common/editor/wmv/wmv-codec.ts';
import { assertFiniteVideoKeyframeContainer } from '../src/common/editor/video-keyframe-video-container.ts';
import { assertFiniteVideoKeyframeContainerFile } from '../src/common/editor/video-keyframe-video-container-stream.ts';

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

test('legacy video copies a selected Blob by bounded ranges and never materializes it whole', async () => {
	const fixture = new URL('../native/framescaper-media-host/tests/fixtures/interlaced-64x64-25fps-12frames.m2v.b64', import.meta.url);
	const bytes = Buffer.from(await readFile(fixture, 'utf8'), 'base64');
	let ranges = 0;
	class BoundedSource extends Blob {
		override arrayBuffer(): Promise<ArrayBuffer> { throw new Error('Unbounded source read'); }
		override slice(start = 0, end = this.size): Blob {
			assert.ok(end - start <= 1024 * 1024);
			ranges++;
			return super.slice(start, end);
		}
	}
	const source = new BoundedSource([bytes, new Uint8Array(1024 * 1024)]);
	const output = await transcodeLegacyVideo(source, payload);
	assert.equal((await demuxVideoTiming(output)).presentationTicks.length, 12);
	assert.equal(ranges, 2);
});

test('a cancelled legacy video import stops before opening the codec payload', async () => {
	const controller = new AbortController();
	const reason = new Error('The caller cancelled import.');
	controller.abort(reason);
	await assert.rejects(
		transcodeLegacyVideo(Uint8Array.of(1), () => { throw new Error('Payload loaded after cancellation'); }, false, controller.signal),
		error => error === reason,
	);
});

test('cancellation during the first legacy-video range prevents the next read', async () => {
	const controller = new AbortController();
	let reads = 0;
	const reason = new Error('Cancel this source read.');
	class AbortedSource extends Blob {
		override slice(start = 0, end = this.size): Blob {
			reads++;
			controller.abort(reason);
			return super.slice(start, end);
		}
	}
	const input = new AbortedSource([new Uint8Array(1024 * 1024 + 1)]);
	await assert.rejects(transcodeLegacyVideo(input, payload, true, controller.signal), error => error === reason);
	assert.equal(reads, 1);
});

test('PAL DV keeps the last picture when its audio stops before the frame boundary', async () => {
	const session = await openBundledVideoEncodeSession({
		format: 'dv', width: 720, height: 576, frameRate: { num: 25, den: 1 }, frameCount: 1,
		channelCount: 2, sampleRate: 48_000, audioFrames: 1919, quality: 'balanced',
	}, payload);
	try {
		const picture = session.video(new Uint8Array(720 * 576 * 4));
		const samples = session.audio(new Uint8Array(1919 * 2 * 4));
		const final = session.finish();
		const output = Buffer.concat([picture, samples, final.bytes]);
		assert.equal(output.byteLength, 144_000);
		assert.equal((await demuxVideoTiming(await transcodeLegacyVideo(output, payload))).presentationTicks.length, 1);
	} finally { session.close(); }
});

test('ISO legacy deliveries require a complete movie and media data in memory and on a file port', async () => {
	const ftypOnly = Uint8Array.of(0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70, 0x71, 0x74, 0x20, 0x20, 0, 0, 0, 0);
	const port = {
		async statFile() { return { size: ftypOnly.byteLength }; },
		async readFileRange(_path: string, offset: number, bytes: number) { return ftypOnly.slice(offset, offset + bytes); },
	};
	for (const format of ['jpeg2000', 'mpeg4-visual'] as const) {
		assert.throws(() => assertFiniteVideoKeyframeContainer(ftypOnly, format), /movie|MP4/u);
		await assert.rejects(assertFiniteVideoKeyframeContainerFile(port, '/synthetic.mov', format), /MP4/u);
	}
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
			validateLegacyVideoOutput(output.subarray(0, LEGACY_VIDEO_VERIFICATION_PREFIX_BYTES), output.byteLength, format);
			switch (format) {
				case 'h263': assert.throws(() => validateLegacyVideoOutput(output, output.byteLength, 'h263plus'), /invalid/u); break;
				case 'h263plus': assert.throws(() => validateLegacyVideoOutput(output, output.byteLength, 'h263'), /invalid/u); break;
				case 'mpeg1': assert.throws(() => validateLegacyVideoOutput(output, output.byteLength, 'mpeg2-program'), /invalid/u); break;
				case 'mpeg2-program': assert.throws(() => validateLegacyVideoOutput(output, output.byteLength, 'mpeg1'), /invalid/u); break;
				case 'rv10': assert.throws(() => validateLegacyVideoOutput(output, output.byteLength, 'rv20'), /invalid/u); break;
				case 'rv20': assert.throws(() => validateLegacyVideoOutput(output, output.byteLength, 'rv10'), /invalid/u); break;
				case 'flv1': {
					const invalid = Buffer.from(output);
					invalid[4] = 4;
					assert.throws(() => validateLegacyVideoOutput(invalid, invalid.byteLength, format), /invalid/u);
					break;
				}
				case 'mjpeg-avi': {
					const invalid = Buffer.from(output);
					const marker = invalid.indexOf('vidsMJPG');
					assert.ok(marker > 0);
					invalid.write('XVID', marker + 4);
					assert.throws(() => validateLegacyVideoOutput(invalid, invalid.byteLength, format), /invalid/u);
					break;
				}
			}
			const timing = await demuxVideoTiming(await transcodeLegacyVideo(output, payload));
			const picture = normalizeVideoSourceCharacteristics(timing.characteristics);
			assert.equal(timing.presentationTicks.length, frameCount);
			if (format === 'h263plus') assert.deepEqual(timing.nominalRate, frameRate);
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
