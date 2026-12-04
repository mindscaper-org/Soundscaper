/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { ALL_FORMATS, BlobSource, BufferTarget, EncodedPacketSink, EncodedVideoPacketSource, Input, Mp4OutputFormat, Output } from 'mediabunny';
import type { DesktopAudioCodecRuntime } from '../src/common/editor/desktop-audio-codec-runtime.ts';
import type { DesktopPcmStreamProducer } from '../src/common/editor/desktop-audio-pcm-stream-write.ts';
import type { DesktopAudioStreamFileResult } from '../src/common/editor/desktop-audio-stream-encoder.ts';
import { DESKTOP_MAIN_AUDIO_CODEC_RUNTIME_MARKER } from '../src/common/editor/desktop-main-audio-codec-runtime-marker.ts';
import { createVideoKeyframeExportPlanV7 } from '../src/common/editor/video-keyframe-export-plan-v7.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { encodeBundledVideoDelivery } from '../src/soundscaper/bundled-video-delivery.ts';
import { nativeDolbyFixture } from './helpers/dolby-native-audio-fixture.ts';
import { unequalAvPreviewFixture } from './helpers/unequal-av-preview-fixture.ts';

for (const format of ['mp4', 'mov'] as const) test(`${format} carries AVC and AC-3 with the authored audio edit`, async () => {
	const plan = createVideoKeyframeExportPlanV7({
		format, sampleRate: 44_100, range: { startFrame: 0, endFrame: 1_470, durationFrames: 1_470 },
		canvas: {
			width: 64, height: 32, frameRate: { num: 30, den: 1 }, fit: 'contain',
			pixelFormat: 'yuv420p', backgroundColor: '#000000', referenceClipId: 'clip', referenceSourceId: 'source',
		},
		activeClipIds: ['clip'], activeSourceIds: ['source'],
		sources: [{ kind: 'video', id: 'source', storageKey: 'video', mimeType: 'video/mp4', contentSha256: '12'.repeat(32) }],
		includeAudio: true, bundledAudioCodec: 'ac3',
	});
	const mix = encodeWav([new Float32Array(4_777).fill(0.25), new Float32Array(4_777).fill(-0.5)], {
		sampleRate: 44_100, float: true,
	});
	const signal = new AbortController().signal;
	let encodedFrames = 0;
	let cleanups = 0;
	const desktopCodec = {
		[DESKTOP_MAIN_AUDIO_CODEC_RUNTIME_MARKER]: true,
		async preparePcmStream(...[geometry, codec, settings]: Parameters<DesktopAudioCodecRuntime['preparePcmStream']>) {
			assert.deepEqual(geometry, { channelCount: 2, sampleRate: 48_000, frameCount: 5_200 });
			assert.equal(codec, 'ac3');
			assert.ok(settings);
			assert.equal(settings.bitRate, 192);
			assert.equal(settings.requireBundledAac, false);
			assert.equal(settings.signal, signal);
			return {
				async encode(producePcm: DesktopPcmStreamProducer): Promise<DesktopAudioStreamFileResult> {
					await producePcm(async (channels) => {
						assert.equal(channels.length, 2);
						assert.equal(channels[0]!.length, channels[1]!.length);
						assert.ok(channels[0]![0]! > 0);
						assert.ok(channels[1]![0]! < 0);
						encodedFrames += channels[0]!.length;
					});
					return { blob: nativeDolbyFixture('ac3'), bytes: null, extension: '.ac3', mimeType: 'audio/ac3',
						async cleanup() { cleanups++; } };
				},
			};
		},
	};
	const result = await encodeBundledVideoDelivery({
		canonicalProject: {}, exportProject: {}, plan, timingBySourceId: new Map(), videoBlobs: new Map(),
		audioMix: new Blob([Uint8Array.from(mix)], { type: 'audio/wav' }), editorFfmpeg: desktopCodec,
		webCodecs: null, signal, assertCurrent() {}, maximumOutputBytes: 64_000,
	}, plan, encodeFixturePicture);
	assert.equal(encodedFrames, 5_200);
	assert.equal(cleanups, 1);
	assert.equal(result.format, format);
	assert.equal(result.extension, `.${format}`);
	assert.equal(result.mimeType, format === 'mov' ? 'video/quicktime' : 'video/mp4');
	assert.equal(result.byteLength, result.bytes.byteLength);
	const output = Buffer.from(result.bytes);
	assert.equal(output.toString('ascii', 8, 12).trim(), format === 'mov' ? 'qt' : 'isom');
	const entry = output.indexOf('elst');
	assert.equal(output.readUInt32BE(entry + 12), 6_240);
	assert.equal(output.readInt32BE(entry + 16), 256);
	assert.ok(output.includes(Buffer.from('dac3')));
});

async function encodeFixturePicture() {
	const original = new Input({ formats: ALL_FORMATS, source: new BlobSource(unequalAvPreviewFixture(2)) });
	const video = await original.getPrimaryVideoTrack();
	assert.ok(video);
	const packet = await new EncodedPacketSink(video).getFirstPacket();
	const decoderConfig = await video.getDecoderConfig();
	assert.ok(packet && decoderConfig);
	const pictureTarget = new BufferTarget();
	const picture = new Output({ target: pictureTarget, format: new Mp4OutputFormat() });
	const source = new EncodedVideoPacketSource('avc');
	picture.addVideoTrack(source, { frameRate: 30 });
	await picture.start();
	await source.add(packet, { decoderConfig });
	source.close();
	await picture.finalize();
	original.dispose();
	assert.ok(pictureTarget.buffer);
	const bytes = new Uint8Array(pictureTarget.buffer);
	return { bytes, byteLength: bytes.byteLength, videoEncoder: 'ffmpeg', format: 'mp4', extension: '.mp4', mimeType: 'video/mp4',
		frameCount: 1, rgbaChunkCount: 1, outputChunkCount: 1 } as const;
}
