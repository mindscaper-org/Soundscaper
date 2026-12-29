/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { ALL_FORMATS, BlobSource, BufferTarget, EncodedPacket, EncodedPacketSink, EncodedVideoPacketSource, Input, Mp4OutputFormat, Output } from 'mediabunny';
import { AC3_ENCODER_DELAY, AC3_FRAME_SAMPLES, readAc3Syncframe } from '../src/common/editor/ac3/ac3-syncframes.ts';
import type { DesktopPcmStreamProducer } from '../src/common/editor/desktop-audio-pcm-stream-write.ts';
import type { DesktopAudioStreamFileResult } from '../src/common/editor/desktop-audio-stream-encoder.ts';
import { DESKTOP_MAIN_AUDIO_CODEC_RUNTIME_MARKER } from '../src/common/editor/desktop-main-audio-codec-runtime-marker.ts';
import { createVideoKeyframeExportPlanV7 } from '../src/common/editor/video-keyframe-export-plan-v7.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { encodeBundledVideoDelivery } from '../src/soundscaper/bundled-video-delivery.ts';
import { nativeDolbyFixture } from './helpers/dolby-native-audio-fixture.ts';
import { unequalAvPreviewFixture } from './helpers/unequal-av-preview-fixture.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

const VIDEO_FRAMES = 300;
const SAMPLE_RATE = 48_000;
const RATE = { num: 30, den: 1 };

for (const phase of ['audio encoding', 'size approval'] as const) void test(`bundled video keeps its encoded picture through ${phase}`, async context => {
	const picture = await encodePicture();
	const audioFrames = VIDEO_FRAMES * SAMPLE_RATE / RATE.num;
	const originalDolby = new Uint8Array(await nativeDolbyFixture('ac3').arrayBuffer());
	const dolbyFrame = readAc3Syncframe(originalDolby);
	assert.ok(dolbyFrame);
	const audioPacketCount = Math.ceil((audioFrames + AC3_ENCODER_DELAY) / AC3_FRAME_SAMPLES);
	const audioPacket = originalDolby.slice(0, dolbyFrame.byteLength);
	const audio = new Blob(createFixtureArray(audioPacketCount, () => audioPacket), { type: 'audio/ac3' });
	const plan = createVideoKeyframeExportPlanV7({ format: 'mp4', includeAudio: true, bundledAudioCodec: 'ac3', sampleRate: SAMPLE_RATE,
		range: { startFrame: 0, endFrame: audioFrames, durationFrames: audioFrames },
		canvas: { width: 64, height: 32, frameRate: RATE, fit: 'contain', pixelFormat: 'yuv420p',
			backgroundColor: '#000000', referenceClipId: 'clip', referenceSourceId: 'camera' },
		activeClipIds: ['clip'], activeSourceIds: ['camera'],
		sources: [{ kind: 'video', id: 'camera', storageKey: 'camera', mimeType: 'video/mp4', contentSha256: '12'.repeat(32) }],
	});
	const audioMix = new Blob([Uint8Array.from(encodeWav([new Float32Array(audioFrames), new Float32Array(audioFrames)],
		{ sampleRate: SAMPLE_RATE, float: true }))], { type: 'audio/wav' });
	let cleanups = 0;
	let approvals = 0;
	const request = {
		canonicalProject: {}, exportProject: {}, plan, timingBySourceId: new Map(), videoBlobs: new Map(), audioMix,
		webCodecs: null, signal: new AbortController().signal, assertCurrent() {}, maximumOutputBytes: 4_096,
		async confirmFileSizeWarning() {
			if (++approvals === 1 && phase === 'size approval') picture.bytes.fill(0);
			return true;
		},
		editorFfmpeg: { [DESKTOP_MAIN_AUDIO_CODEC_RUNTIME_MARKER]: true, async preparePcmStream() {
			return { async encode(produce: DesktopPcmStreamProducer): Promise<DesktopAudioStreamFileResult> {
				if (phase === 'audio encoding') picture.bytes.fill(0);
				let frames = 0;
				await produce(async channels => { frames += channels[0]?.length ?? 0; });
				assert.equal(frames, audioFrames);
				return { blob: audio, extension: '.ac3', mimeType: 'audio/ac3', bytes: null, async cleanup() { ++cleanups; } };
			} };
		} },
	};
	const BlobConstructor = globalThis.Blob;
	const pictureBlobs = new WeakSet<Blob>();
	const slice = BlobConstructor.prototype.slice;
	const stream = BlobConstructor.prototype.stream;
	let streamedPictureBytes = 0;
	const observeSlice = context.mock.method(BlobConstructor.prototype, 'slice', function (this: Blob, start?: number, end?: number, type?: string) {
		const result = slice.call(this, start, end, type);
		if (pictureBlobs.has(this)) pictureBlobs.add(result);
		return result;
	});
	const observeStream = context.mock.method(BlobConstructor.prototype, 'stream', function (this: Blob) {
		const result = stream.call(this);
		return pictureBlobs.has(this) ? result.pipeThrough(new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
			transform(chunk, controller) { streamedPictureBytes += chunk.byteLength; controller.enqueue(chunk); },
		})) : result;
	});
	globalThis.Blob = new Proxy(BlobConstructor, {
		construct(target, args, newTarget) {
			const result = Reflect.construct(target, args, newTarget) as Blob;
			const parts: unknown = args[0];
			if (Array.isArray(parts) && parts[0] === picture.bytes) pictureBlobs.add(result);
			return result;
		},
	});
	const result = await encodeBundledVideoDelivery(request, plan, async () => ({ bytes: picture.bytes, frameCount: VIDEO_FRAMES,
		format: 'mp4', extension: '.mp4', mimeType: 'video/mp4', videoEncoder: 'ffmpeg', byteLength: picture.bytes.byteLength,
		rgbaChunkCount: 0, outputChunkCount: 1,
	})).finally(() => { globalThis.Blob = BlobConstructor; observeStream.mock.restore(); observeSlice.mock.restore(); });
	assert.ok(approvals >= 1);
	assert.equal(cleanups, 1);
	assert.ok(picture.bytes.every(value => value === 0));
	const output = new Input({ formats: ALL_FORMATS, source: new BlobSource(new Blob([result.bytes])) });
	try {
		const video = await output.getPrimaryVideoTrack();
		const sound = await output.getPrimaryAudioTrack();
		assert.ok(video && sound);
		let accountedVideo = 0;
		for await (const packet of new EncodedPacketSink(video).packets()) {
			assert.deepEqual(packet.data, picture.packet);
			assert.ok(Math.abs(packet.timestamp - accountedVideo / RATE.num) < 1 / SAMPLE_RATE);
			accountedVideo++;
		}
		let accountedAudio = 0;
		for await (const packet of new EncodedPacketSink(sound).packets()) {
			assert.deepEqual(packet.data, audioPacket);
			accountedAudio++;
		}
		assert.equal(accountedVideo, VIDEO_FRAMES);
		assert.equal(accountedAudio, audioPacketCount);
	} finally { output.dispose(); }
	context.diagnostic(`${String(streamedPictureBytes)} of ${String(picture.bytes.byteLength)} encoded picture bytes copied through Blob reads`);
	assert.equal(streamedPictureBytes, 0);
});

async function encodePicture() {
	const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(unequalAvPreviewFixture(2)) });
	try {
		const track = await input.getPrimaryVideoTrack();
		assert.ok(track);
		const packet = await new EncodedPacketSink(track).getFirstPacket();
		const decoderConfig = await track.getDecoderConfig();
		assert.ok(packet && decoderConfig);
		const target = new BufferTarget();
		const output = new Output({ target, format: new Mp4OutputFormat() });
		const encoder = new EncodedVideoPacketSource('avc');
		output.addVideoTrack(encoder, { frameRate: RATE.num });
		await output.start();
		for (let index = 0; index < VIDEO_FRAMES; index++) {
			await encoder.add(new EncodedPacket(packet.data, 'key', index / RATE.num, 1 / RATE.num, index),
				index === 0 ? { decoderConfig } : undefined);
		}
		encoder.close();
		await output.finalize();
		assert.ok(target.buffer);
		return { bytes: new Uint8Array(target.buffer), packet: packet.data };
	} finally { input.dispose(); }
}
