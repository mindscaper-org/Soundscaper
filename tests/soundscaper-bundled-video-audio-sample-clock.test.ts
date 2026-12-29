/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { ALL_FORMATS, BlobSource, BufferTarget, EncodedPacketSink, EncodedVideoPacketSource, Input, Mp4OutputFormat, Output } from 'mediabunny';

import type { DesktopAudioCodecRuntime } from '../src/common/editor/desktop-audio-codec-runtime.ts';
import type { DesktopPcmStreamProducer } from '../src/common/editor/desktop-audio-pcm-stream-write.ts';
import type { DesktopAudioStreamFileResult } from '../src/common/editor/desktop-audio-stream-encoder.ts';
import { DESKTOP_MAIN_AUDIO_CODEC_RUNTIME_MARKER } from '../src/common/editor/desktop-main-audio-codec-runtime-marker.ts';
import { createVideoKeyframeExportPlanV7 } from '../src/common/editor/video-keyframe-export-plan-v7.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { encodeBundledVideoDelivery } from '../src/soundscaper/bundled-video-delivery.ts';
import { aacLcM4a48_000Fixture } from './helpers/os-audio-codec-fixtures.ts';
import { unequalAvPreviewFixture } from './helpers/unequal-av-preview-fixture.ts';

test('bundled video exports matching-clock PCM without loading the sample-rate converter', async context => {
	context.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) });
	const picture = await singlePicture();
	const encodedAudio = new Blob([Uint8Array.from(aacLcM4a48_000Fixture())], { type: 'audio/mp4' });
	const outputClock = 48_000;
	const outputFrames = outputClock / 30;
	const PCM = [Float32Array.of(0.125, -0, 0.5, 0.25), Float32Array.of(-0.25, 0, -0.5, -0.125)];
	const loadedConverter: string[] = [];
	const hooks = registerHooks({ load(url, options, nextLoad) {
		if (url.endsWith('/sample-rate/converter.ts')) loadedConverter.push('converter');
		if (url.endsWith('/sample-rate/native/resample-wasm.mjs')) loadedConverter.push('WASM source');
		return nextLoad(url, options);
	} });
	try {
		const sameRate = await deliver(outputClock);
		const sameRateLoads = loadedConverter.splice(0);
		const exact = PCM.map(plane => { const padded = new Float32Array(outputFrames); padded.set(plane); return padded; });
		assert.deepEqual(sameRate.streamed, exact);
		assert.equal(sameRate.byteLength, sameRate.bytes.byteLength);

		const converted = await deliver(44_100);
		assert.ok(converted.streamed[0]!.subarray(0, 5).some(sample => sample !== 0));
		assert.notDeepEqual(converted.streamed, exact);
		assert.deepEqual(converted.bytes, sameRate.bytes);
		context.diagnostic(`Sample-rate modules loaded by a cold 48 kHz export: ${String(sameRateLoads.length)}`);
		assert.deepEqual({ sameRateLoads, conversionLoads: loadedConverter }, { sameRateLoads: [], conversionLoads: ['converter', 'WASM source'] });
	} finally { hooks.deregister(); }

	async function deliver(sampleRate: number) {
		const rangeFrames = sampleRate / 30;
		const plan = createVideoKeyframeExportPlanV7({
			format: 'mp4', sampleRate, range: { startFrame: 0, endFrame: rangeFrames, durationFrames: rangeFrames },
			canvas: { width: 64, height: 32, frameRate: { num: 30, den: 1 }, fit: 'contain', pixelFormat: 'yuv420p',
				backgroundColor: '#000000', referenceClipId: 'clip', referenceSourceId: 'source' },
			activeClipIds: ['clip'], activeSourceIds: ['source'],
			sources: [{ kind: 'video', id: 'source', storageKey: 'video', mimeType: 'video/mp4', contentSha256: '12'.repeat(32) }],
			includeAudio: true, bundledAudioCodec: 'aac',
		});
		const streamed = PCM.map(() => new Float32Array(outputFrames));
		let offset = 0;
		let cleaned = false;
		const result = await encodeBundledVideoDelivery({
			canonicalProject: {}, exportProject: {}, plan, timingBySourceId: new Map(), videoBlobs: new Map(),
			audioMix: new Blob([Uint8Array.from(encodeWav(PCM, { sampleRate, float: true }))]),
			editorFfmpeg: {
				[DESKTOP_MAIN_AUDIO_CODEC_RUNTIME_MARKER]: true,
				async preparePcmStream(geometry: Parameters<DesktopAudioCodecRuntime['preparePcmStream']>[0], codec: string) {
					assert.deepEqual(geometry, { sampleRate: outputClock, frameCount: outputFrames, channelCount: 2 });
					assert.equal(codec, 'aac-m4a');
					return { async encode(produce: DesktopPcmStreamProducer): Promise<DesktopAudioStreamFileResult> {
						await produce(async channels => {
							streamed.forEach((plane, index) => plane.set(channels[index]!, offset));
							offset += channels[0]!.length;
						});
						return { blob: encodedAudio, bytes: null, extension: '.m4a', mimeType: 'audio/mp4', async cleanup() { cleaned = true; } };
					} };
				},
			},
				webCodecs: null, signal: new AbortController().signal, assertCurrent() {}, maximumOutputBytes: 64_000,
		}, plan, () => Promise.resolve(picture));
		assert.equal(cleaned, true);
		assert.equal(offset, outputFrames);
		assert.equal(result.mimeType, 'video/mp4');
		return { ...result, streamed };
	}
});

async function singlePicture() {
	const original = new Input({ formats: ALL_FORMATS, source: new BlobSource(unequalAvPreviewFixture(2)) });
	try {
		const video = await original.getPrimaryVideoTrack();
		assert.ok(video);
		const packet = await new EncodedPacketSink(video).getFirstPacket();
		const decoderConfig = await video.getDecoderConfig();
		assert.ok(packet && decoderConfig);
		const target = new BufferTarget();
		const picture = new Output({ target, format: new Mp4OutputFormat() });
		const source = new EncodedVideoPacketSource('avc');
		picture.addVideoTrack(source, { frameRate: 30 });
		await picture.start();
		await source.add(packet, { decoderConfig });
		source.close();
		await picture.finalize();
		assert.ok(target.buffer);
		const bytes = new Uint8Array(target.buffer);
		return { bytes, byteLength: bytes.byteLength, videoEncoder: 'ffmpeg', format: 'mp4', extension: '.mp4', mimeType: 'video/mp4',
			frameCount: 1, rgbaChunkCount: 1, outputChunkCount: 1 } as const;
	} finally { original.dispose(); }
}
