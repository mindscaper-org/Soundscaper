/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { ALL_FORMATS, BlobSource, BufferTarget, EncodedPacket, EncodedPacketSink, EncodedVideoPacketSource, Input, Mp4OutputFormat, Output } from 'mediabunny';
import { AC3_ENCODER_DELAY, AC3_FRAME_SAMPLES, readAc3Syncframe } from '../src/common/editor/ac3/ac3-syncframes.ts';
import type { DesktopPcmStreamProducer } from '../src/common/editor/desktop-audio-pcm-stream-write.ts';
import type { DesktopAudioStreamFileResult } from '../src/common/editor/desktop-audio-stream-encoder.ts';
import { DESKTOP_MAIN_AUDIO_CODEC_RUNTIME_MARKER } from '../src/common/editor/desktop-main-audio-codec-runtime-marker.ts';
import { FFMPEG_OUTPUT_STREAM_MAXIMUM_CHUNK_BYTES, type FfmpegOutputSink } from '../src/common/editor/ffmpeg-output-stream.ts';
import { createVideoClip, createVideoSource, createVideoTrack } from '../src/common/editor/project-media-factory.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { digestBytes } from '../src/common/media/bytes.ts';
import { createSoundscaperProjectRuntimeSelection } from '../src/soundscaper/editor-project-runtime-selection.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperVideoExportStrategy, type SoundscaperVideoExportStrategyDependencies } from '../src/soundscaper/video-export-strategy.ts';
import { nativeDolbyFixture } from './helpers/dolby-native-audio-fixture.ts';
import { unequalAvPreviewFixture } from './helpers/unequal-av-preview-fixture.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;
const RATE = { num: 30, den: 1 };

for (const videoFrames of [300, 800]) void test(`direct bundled delivery owns its ${videoFrames}-frame AVC/AC-3 chunks`, async context => {
	const picture = await encodePicture(videoFrames);
	const frameCount = videoFrames * SAMPLE_RATE / RATE.num;
	const pictureSource = createVideoSource({ id: 'camera', mimeType: 'video/mp4', videoCodec: 'avc',
		width: 64, height: 32, sampleFrameCount: frameCount, sourceFrameCount: videoFrames, frameRate: RATE,
		contentSha256: digestBytes(picture.bytes), timingDecision: { mode: 'conform-cfr-at-ingest', rate: RATE },
	});
	const sequence = { id: 'main', rate: RATE, trackIds: ['picture-track'] };
	const clip = createVideoClip({ id: 'picture', sourceId: pictureSource.id, sequenceId: sequence.id, sequenceStartFrame: 0,
		sequenceFrameCount: videoFrames, sourceInFrame: 0, sourceFrameCount: videoFrames },
	{ source: pictureSource, sequence, projectSampleRate: SAMPLE_RATE });
	const project = createSoundscaperProject({ id: 'direct-mux-sink', sampleRate: SAMPLE_RATE,
		sources: [pictureSource], clips: [clip], tracks: [createVideoTrack({ id: 'picture-track', clipIds: [clip.id] })],
		primarySequenceId: sequence.id, sequences: [sequence],
	});
	const pictureBlob = new Blob([picture.bytes], { type: 'video/mp4' });
	const strategy = createSoundscaperVideoExportStrategy(createSoundscaperProjectRuntimeSelection(), {
		async encodeOffline(request) {
			assert.equal(request.sources[0]?.blob, pictureBlob);
			assert.equal(request.endFrame, frameCount);
			return { bytes: picture.bytes, byteLength: picture.bytes.byteLength, frameCount: videoFrames,
				format: 'mp4', extension: '.mp4', mimeType: 'video/mp4', videoEncoder: 'ffmpeg', rgbaChunkCount: 0, outputChunkCount: 1 };
		},
		async encodeOfflineToSink() { assert.fail('Bundled audio delivery must mux AVC and AC-3 first.'); },
	} satisfies SoundscaperVideoExportStrategyDependencies);
	const exportProject = strategy.createExportProject({ canonicalProject: project, delivery: { project,
		audioRenderedFallback: null, videoRenderedFallback: null, requiredAudioSourceIds: [], requiredVideoSourceIds: [] } });
	const plan = strategy.createPlan({ canonicalProject: project, exportProject, format: 'mp4', range: 'project',
		includeAudio: true, canvas: undefined, bundledAudioCodec: 'ac3' });
	assert.ok(plan);
	const dolby = new Uint8Array(await nativeDolbyFixture('ac3').arrayBuffer());
	const dolbyFrame = readAc3Syncframe(dolby);
	assert.ok(dolbyFrame);
	const audioPacketCount = Math.ceil((frameCount + AC3_ENCODER_DELAY) / AC3_FRAME_SAMPLES);
	const audioPacket = dolby.slice(0, dolbyFrame.byteLength);
	const encodedAudio = new Blob(createFixtureArray(audioPacketCount, () => audioPacket), { type: 'audio/ac3' });
	const audioMix = new Blob([Uint8Array.from(encodeWav([new Float32Array(frameCount), new Float32Array(frameCount)],
		{ sampleRate: SAMPLE_RATE, float: true }))], { type: 'audio/wav' });
	const written: Uint8Array[] = [];
	let opened = 0;
	let cleanups = 0;
	const sink: FfmpegOutputSink<Buffer> = {
		async open(length) { opened = length; assert.equal(cleanups, 1); },
		async write(chunk) {
			written.push(Uint8Array.from(chunk));
			// Mutating the first buffer must leave any later payload intact.
			if (written.length === 1) new Uint8Array(chunk.buffer).fill(0);
		},
		async close() { return Buffer.concat(written); },
		async abort(reason) { throw reason; },
	};
	const slice = Uint8Array.prototype.slice;
	let copied = 0;
	const observe = context.mock.method(Uint8Array.prototype, 'slice', function (this: Uint8Array, start?: number, end?: number) {
		const result = slice.call(this, start, end);
		if (this.byteLength >= 8 && new DataView(this.buffer, this.byteOffset, this.byteLength).getUint32(4) === 0x66747970
			&& new Error().stack?.includes('/video-export-strategy.ts:')) copied += result.byteLength;
		return result;
	});
	const result = await strategy.encodeToSink({ canonicalProject: project, exportProject, plan,
		videoBlobs: new Map([[pictureSource.id, pictureBlob]]), timingBySourceId: new Map(), audioMix, webCodecs: null,
		maximumOutputBytes: 2 * FFMPEG_OUTPUT_STREAM_MAXIMUM_CHUNK_BYTES, signal: new AbortController().signal, assertCurrent() {},
		editorFfmpeg: { [DESKTOP_MAIN_AUDIO_CODEC_RUNTIME_MARKER]: true, async preparePcmStream() {
			return { async encode(produce: DesktopPcmStreamProducer): Promise<DesktopAudioStreamFileResult> {
				let frames = 0;
				await produce(async channels => { frames += channels[0]?.length ?? 0; });
				assert.equal(frames, frameCount);
				return { blob: encodedAudio, extension: '.ac3', mimeType: 'audio/ac3', bytes: null, async cleanup() { ++cleanups; } };
			} };
		} },
	}, sink).finally(() => { observe.mock.restore(); });
	const singleChunk = videoFrames === 300;
	assert.equal(written.length, singleChunk ? 1 : 2);
	assert.equal(result.chunkCount, written.length);
	assert.equal(result.byteLength, opened);
	assert.equal(result.output.byteLength, opened);
	const reopened = new Input({ formats: ALL_FORMATS, source: new BlobSource(new Blob([Uint8Array.from(result.output)])) });
	try {
		const sound = await reopened.getPrimaryAudioTrack();
		const visual = await reopened.getPrimaryVideoTrack();
		assert.ok(sound && visual);
		let accountedAudio = 0;
		for await (const packet of new EncodedPacketSink(sound).packets()) {
			assert.deepEqual(packet.data, audioPacket);
			accountedAudio++;
		}
		assert.equal(accountedAudio, audioPacketCount);
		let accountedVideo = 0;
		for await (const packet of new EncodedPacketSink(visual).packets()) {
			assert.deepEqual(packet.data, picture.packet);
			assert.ok(Math.abs(packet.timestamp - accountedVideo / RATE.num) < 1 / 48_000);
			accountedVideo++;
		}
		assert.equal(accountedVideo, videoFrames);
	} finally { reopened.dispose(); }
	context.diagnostic(`${String(copied)} of ${String(opened)} bundled delivery bytes copied for the sink`);
	assert.equal(copied, singleChunk ? 0 : opened);
});

async function encodePicture(frameCount: number) {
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
		for (let index = 0; index < frameCount; index++) {
			await encoder.add(new EncodedPacket(packet.data, 'key', index / RATE.num, 1 / RATE.num, index),
				index === 0 ? { decoderConfig } : undefined);
		}
		encoder.close();
		await output.finalize();
		assert.ok(target.buffer);
		return { bytes: new Uint8Array(target.buffer), packet: packet.data };
	} finally { input.dispose(); }
}
