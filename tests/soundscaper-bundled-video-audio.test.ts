/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { ALL_FORMATS, BlobSource, BufferTarget, EncodedPacket, EncodedPacketSink, EncodedVideoPacketSource, Input, InputVideoTrack, Mp4OutputFormat, Output } from 'mediabunny';
import { AC3_ENCODER_DELAY, AC3_FRAME_SAMPLES, readAc3Syncframe } from '../src/common/editor/ac3/ac3-syncframes.ts';
import type { DesktopAudioCodecRuntime } from '../src/common/editor/desktop-audio-codec-runtime.ts';
import type { DesktopPcmStreamProducer } from '../src/common/editor/desktop-audio-pcm-stream-write.ts';
import type { DesktopAudioStreamFileResult } from '../src/common/editor/desktop-audio-stream-encoder.ts';
import { DESKTOP_MAIN_AUDIO_CODEC_RUNTIME_MARKER } from '../src/common/editor/desktop-main-audio-codec-runtime-marker.ts';
import type { FfmpegOutputSink } from '../src/common/editor/ffmpeg-output-stream.ts';
import { createVideoSource, createVideoTrack } from '../src/common/editor/project-media-factory.ts';
import { createSampleRateConverter, SAMPLE_RATE_CONVERTER_BLOCK_FRAMES } from '../src/common/editor/sample-rate/converter.ts';
import { createVideoKeyframeExportPlanV7 } from '../src/common/editor/video-keyframe-export-plan-v7.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { muxSoundscaperVideoAudio } from '../src/soundscaper/bundled-video-audio-mux.ts';
import { encodeBundledVideoDelivery } from '../src/soundscaper/bundled-video-delivery.ts';
import { createSoundscaperProjectRuntimeSelection } from '../src/soundscaper/editor-project-runtime-selection.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import {
	createSoundscaperVideoExportStrategy,
	type SoundscaperVideoExportStrategyDependencies,
} from '../src/soundscaper/video-export-strategy.ts';
import { deferred } from './helpers/async-test-control.ts';
import { nativeDolbyFixture } from './helpers/dolby-native-audio-fixture.ts';
import { aacLcM4a44_100Fixture, aacLcM4a48_000Fixture } from './helpers/os-audio-codec-fixtures.ts';
import { unequalAvPreviewFixture } from './helpers/unequal-av-preview-fixture.ts';

for (const [format, codec, sourceFrames, expectedFrames] of [
	['mp4', 'ac3', 4_777, 5_200],
	['mov', 'ac3', 4_777, 5_200],
	['mp4', 'aac', 1_400, 1_600],
] as const) test(`${format} carries AVC and ${codec} with the authored audio edit`, async () => {
	const plan = createVideoKeyframeExportPlanV7({
		format, sampleRate: 44_100, range: { startFrame: 0, endFrame: 1_470, durationFrames: 1_470 },
		canvas: {
			width: 64, height: 32, frameRate: { num: 30, den: 1 }, fit: 'contain',
			pixelFormat: 'yuv420p', backgroundColor: '#000000', referenceClipId: 'clip', referenceSourceId: 'source',
		},
		activeClipIds: ['clip'], activeSourceIds: ['source'],
		sources: [{ kind: 'video', id: 'source', storageKey: 'video', mimeType: 'video/mp4', contentSha256: '12'.repeat(32) }],
		includeAudio: true, bundledAudioCodec: codec,
	});
	const mix = encodeWav([new Float32Array(sourceFrames).fill(0.25), new Float32Array(sourceFrames).fill(-0.5)], {
		sampleRate: 44_100, float: true,
	});
	const signal = new AbortController().signal;
	let encodedFrames = 0;
	let cleanups = 0;
	const desktopCodec = {
		[DESKTOP_MAIN_AUDIO_CODEC_RUNTIME_MARKER]: true,
		async preparePcmStream(...[geometry, requestedCodec, settings]: Parameters<DesktopAudioCodecRuntime['preparePcmStream']>) {
			assert.deepEqual(geometry, { channelCount: 2, sampleRate: 48_000, frameCount: expectedFrames });
			assert.equal(requestedCodec, codec === 'aac' ? 'aac-m4a' : 'ac3');
			assert.ok(settings);
			assert.equal(settings.bitRate, 192);
			assert.equal(settings.requireBundledAac, codec === 'aac');
			assert.equal(settings.signal, signal);
			return {
				async encode(producePcm: DesktopPcmStreamProducer): Promise<DesktopAudioStreamFileResult> {
					await producePcm(async (channels) => {
						assert.equal(channels.length, 2);
						assert.equal(channels[0]!.length, channels[1]!.length);
						if (encodedFrames === 0) {
							assert.ok(channels[0]![0]! > 0);
							assert.ok(channels[1]![0]! < 0);
						}
						encodedFrames += channels[0]!.length;
					});
					const audio = codec === 'aac'
						? { blob: new Blob([Uint8Array.from(aacLcM4a48_000Fixture())]), extension: '.m4a' as const, mimeType: 'audio/mp4' }
						: { blob: nativeDolbyFixture('ac3'), extension: '.ac3' as const, mimeType: 'audio/ac3' };
					return { ...audio, bytes: null, async cleanup() { cleanups++; } };
				},
			};
		},
	};
	const request = {
		canonicalProject: {}, exportProject: {}, plan, timingBySourceId: new Map(), videoBlobs: new Map(),
		audioMix: new Blob([Uint8Array.from(mix)], { type: 'audio/wav' }), editorFfmpeg: desktopCodec,
		webCodecs: null, signal, assertCurrent() {}, maximumOutputBytes: 64_000,
	};
	if (codec === 'aac') await assert.rejects(encodeBundledVideoDelivery({
		...request, editorFfmpeg: {},
	}, plan, encodeFixturePicture), /requires a desktop MP4 or MOV delivery/u);
	const result = await encodeBundledVideoDelivery(request, plan, encodeFixturePicture);
	assert.equal(encodedFrames, expectedFrames);
	assert.equal(cleanups, 1);
	assert.equal(result.format, format);
	assert.equal(result.extension, `.${format}`);
	assert.equal(result.mimeType, format === 'mov' ? 'video/quicktime' : 'video/mp4');
	assert.equal(result.byteLength, result.bytes.byteLength);
	const output = Buffer.from(result.bytes);
	assert.equal(output.toString('ascii', 8, 12).trim(), format === 'mov' ? 'qt' : 'isom');
	const entry = output.indexOf('elst');
	assert.equal(output.readUInt32BE(entry + 12), codec === 'aac' ? 1_920 : 6_240);
	assert.equal(output.readInt32BE(entry + 16), codec === 'aac' ? 2_048 : 256);
	assert.ok(output.includes(Buffer.from(codec === 'aac' ? 'mp4a' : 'dac3')));
	if (codec === 'aac') {
		assert.deepEqual(await aacPacketBytes(result.bytes), await aacPacketBytes(aacLcM4a48_000Fixture()));
	}
});

test('the mux rejects picture geometry and packets that disagree with the delivery plan', async () => {
	const fixture = await encodeFixturePicture();
	const picture = new Blob([fixture.bytes]);
	const audio = nativeDolbyFixture('ac3');
	const request = {
		format: 'mp4', codec: 'ac3', picture, audio, width: 64, height: 32,
		frameRate: { num: 30, den: 1 }, videoFrameCount: 1, channelCount: 2,
		frameCount: 5_200, maximumOutputBytes: 64_000,
	} as const;

	for (const [changes, refusal] of [
		[{ width: 96 }, /did not produce the admitted AVC track/u],
		[{ videoFrameCount: 0 }, /extra picture frames/u],
		[{ videoFrameCount: 2 }, /fewer picture frames/u],
		[{ channelCount: 1 }, /AC-3 packets do not match/u],
		[{ audio: audio.slice(0, audio.size - 1) }, /AC-3 packets do not match/u],
		[{ audio: new Blob([audio, audio]) }, /extra packets/u],
		[{ audio: audio.slice(0, audio.size / 2) }, /cannot cover the authored duration/u],
		[{ codec: 'aac', audio: new Blob([Uint8Array.from(aacLcM4a44_100Fixture())]) }, /admitted video audio track/u],
	] as const) {
		await assert.rejects(muxSoundscaperVideoAudio({ ...request, ...changes }), refusal);
	}
});

void test('bundled video mux rechecks delivery authority before picture and audio reads', async context => {
	const fixture = await encodeFixturePicture();
	const picture = new Blob([fixture.bytes]);
	const aac = Uint8Array.from(aacLcM4a48_000Fixture());
	const audio = new Blob([aac]);
	const approval = deferred<boolean>();
	const waiting = deferred<void>();
	const cancellation = new AbortController();
	const reason = new DOMException('The delivery closed before reading the approved picture.', 'AbortError');
	const request = {
		format: 'mp4', codec: 'aac', picture, audio, width: 64, height: 32, frameRate: { num: 30, den: 1 },
		videoFrameCount: 1, channelCount: 2, frameCount: 1600, maximumOutputBytes: 1,
	} as const;
	let pictureReads = 0;
	const slice = picture.slice.bind(picture);
	const observed = context.mock.method(picture, 'slice', (...bounds: Parameters<Blob['slice']>) => {
		pictureReads += 1;
		return slice(...bounds);
	});
	const pending = muxSoundscaperVideoAudio({ ...request, signal: cancellation.signal, confirmFileSizeWarning(warning) {
		assert.equal(warning.byteLength, picture.size + audio.size);
		waiting.resolve();
		return approval.promise;
	} });
	const rejected = assert.rejects(pending, error => error === reason);
	await waiting.promise;
	approval.resolve(true);
	// Retire the delivery after the warning accepts and before the mux resumes.
	queueMicrotask(() => cancellation.abort(reason));
	try { await rejected; } finally { observed.mock.restore(); }
	context.diagnostic(`${String(pictureReads)} picture reads after cancellation`);
	assert.equal(pictureReads, 0);

	const probing = new AbortController();
	const probeReason = new DOMException('Cancel after inspecting the encoded picture.', 'AbortError');
	const getPictureConfig = InputVideoTrack.prototype.getDecoderConfig;
	const probe = context.mock.method(InputVideoTrack.prototype, 'getDecoderConfig', async function (this: InputVideoTrack) {
		const config = await getPictureConfig.call(this);
		assert.ok(config);
		probing.abort(probeReason);
		return config;
	});
	const audioReads = context.mock.method(audio, 'slice');
	try {
		await assert.rejects(muxSoundscaperVideoAudio({ ...request, signal: probing.signal, confirmFileSizeWarning: async () => true }),
			error => error === probeReason);
	} finally { probe.mock.restore(); audioReads.mock.restore(); }
	context.diagnostic(`${String(audioReads.mock.callCount())} AAC reads after picture admission was cancelled`);
	assert.equal(audioReads.mock.callCount(), 0);

	const retry = await muxSoundscaperVideoAudio({ ...request, confirmFileSizeWarning: async () => true });
	assert.deepEqual(await aacPacketBytes(retry), await aacPacketBytes(aac));
	assert.deepEqual((await firstPicturePacket(retry)).data, (await firstPicturePacket(fixture.bytes)).data);
});

test('bundled audio muxing preserves the planned fractional picture endpoint and rejects different video timing', async () => {
	const frameRate = { num: 30_000, den: 1001 };
	const expectedEnd = frameRate.den / frameRate.num;
	const audio = aacLcM4a48_000Fixture();
	const request = {
		format: 'mp4', codec: 'aac', audio: new Blob([Uint8Array.from(audio)]), width: 64, height: 32,
		frameRate, videoFrameCount: 1, channelCount: 2, frameCount: 1602, maximumOutputBytes: 64_000,
	} as const;
	const valid = await encodeFixturePicture({ duration: expectedEnd, frameRate: frameRate.num / frameRate.den });
	const wrong = await encodeFixturePicture({ duration: 0.1, frameRate: frameRate.num / frameRate.den });
	const validPacket = await firstPicturePacket(valid.bytes);
	const wrongPacket = await firstPicturePacket(wrong.bytes);
	assert.ok(Math.abs(validPacket.duration - expectedEnd) < 0.0001);
	assert.ok(Math.abs(wrongPacket.duration - 0.1) < 0.0001);
	assert.deepEqual(wrongPacket.data, validPacket.data);
	const muxed = await muxSoundscaperVideoAudio({ ...request, picture: new Blob([valid.bytes]) });
	const muxedPacket = await firstPicturePacket(muxed);
	assert.deepEqual(muxedPacket.data, validPacket.data);
	assert.deepEqual(await aacPacketBytes(muxed), await aacPacketBytes(audio));
	assert.ok(Math.abs(muxedPacket.timestamp + muxedPacket.duration - expectedEnd) < 0.0001);
	await assert.rejects(muxSoundscaperVideoAudio({ ...request, picture: new Blob([wrong.bytes]) }),
		/picture presentation duration does not match the delivery plan/u);
});

for (const inputRate of [48_000, 44_100, 96_000, 8_000]) void test(`bundled video delivery pads a short ${inputRate} Hz mix in bounded PCM blocks`, async () => {
	const sampleRate = 48_000;
	const rate = { num: 1, den: 1 };
	const plan = createVideoKeyframeExportPlanV7({
		format: 'mp4', sampleRate: inputRate, range: { startFrame: 0, endFrame: inputRate, durationFrames: inputRate },
		canvas: { width: 64, height: 32, frameRate: rate, fit: 'contain', pixelFormat: 'yuv420p',
			backgroundColor: '#000000', referenceClipId: 'clip', referenceSourceId: 'source' },
		activeClipIds: ['clip'], activeSourceIds: ['source'],
		sources: [{ kind: 'video', id: 'source', storageKey: 'video', mimeType: 'video/mp4', contentSha256: '12'.repeat(32) }],
		includeAudio: true, bundledAudioCodec: 'ac3',
	});
	assert.equal(plan.outputFrameCount, 1);
	const picture = await encodeFixturePicture({ duration: 1, frameRate: 1 });
	const original = new Uint8Array(await nativeDolbyFixture('ac3').arrayBuffer());
	const packet = readAc3Syncframe(original);
	assert.ok(packet);
	const encodedFrames = Math.ceil((sampleRate + AC3_ENCODER_DELAY) / AC3_FRAME_SAMPLES);
	const ac3Frame = original.slice(0, packet.byteLength);
	const audio = new Blob(Array.from({ length: encodedFrames }, () => ac3Frame));
	const sourceFrames = inputRate === 8_000 ? 1 : inputRate === 96_000 ? 10_003 : 1_003;
	const mix = [0.25, -0.5].map(gain => Float32Array.from({ length: sourceFrames }, (_, frame) => gain * Math.cos(frame / 31)));
	const converter = createSampleRateConverter(inputRate, sampleRate, 2);
	const reference = mix.map(() => new Float32Array(sampleRate));
	let referenceOffset = 0;
	function copyReference(planes: readonly Float32Array[]) {
		reference.forEach((plane, channel) => plane.set(planes[channel]!, referenceOffset));
		referenceOffset += planes[0]!.length;
	}
	for (let offset = 0; offset < sourceFrames; offset += SAMPLE_RATE_CONVERTER_BLOCK_FRAMES) {
		copyReference(converter.push(mix.map(plane => plane.subarray(offset, offset + SAMPLE_RATE_CONVERTER_BLOCK_FRAMES))));
	}
	copyReference(converter.finish(sampleRate));
	const mixFrames = Math.ceil(sourceFrames * sampleRate / inputRate);
	assert.ok(reference.every(plane => plane.subarray(Math.max(0, mixFrames - 12), mixFrames).some(sample => sample !== 0)));
	if (inputRate === 8_000) assert.notEqual(reference[0]![mixFrames], 0);
	const writes: number[] = [];
	const delivered = mix.map(() => new Float32Array(sampleRate));
	const abort = new AbortController();
	const cancellation = new DOMException('Canceled during picture-only padding', 'AbortError');
	let cancelDuringPadding = false;
	let currentFrame = 0;
	let cleanups = 0;
	const request: Parameters<typeof encodeBundledVideoDelivery>[0] = {
		canonicalProject: {}, exportProject: {}, plan, timingBySourceId: new Map(), videoBlobs: new Map(),
		audioMix: new Blob([Uint8Array.from(encodeWav(mix, { sampleRate: inputRate, float: true }))]),
		editorFfmpeg: {
			[DESKTOP_MAIN_AUDIO_CODEC_RUNTIME_MARKER]: true,
			async preparePcmStream(geometry: Parameters<DesktopAudioCodecRuntime['preparePcmStream']>[0]) {
				assert.deepEqual(geometry, { sampleRate, frameCount: sampleRate, channelCount: 2 });
				return { async encode(produce: DesktopPcmStreamProducer): Promise<DesktopAudioStreamFileResult> {
					await produce(async channels => {
						const size = channels[0]!.length;
						assert.equal(channels[1]!.length, size);
						writes.push(size);
						delivered.forEach((plane, index) => plane.set(channels[index]!, currentFrame));
						if (cancelDuringPadding && currentFrame >= mixFrames) abort.abort(cancellation);
						currentFrame += size;
					});
					return { blob: audio, bytes: null, extension: '.ac3', mimeType: 'audio/ac3', async cleanup() { cleanups++; } };
				} };
			},
		},
		webCodecs: null, signal: abort.signal, assertCurrent() { abort.signal.throwIfAborted(); }, maximumOutputBytes: 64_000,
	};
	const result = await encodeBundledVideoDelivery(request, plan, () => Promise.resolve(picture));
	assert.equal(currentFrame, sampleRate);
	assert.equal(cleanups, 1);
	assert.deepEqual(delivered, reference);
	assert.deepEqual(await audioPacketBytes(result.bytes, 'ac-3'), Array.from({ length: encodedFrames }, () => ac3Frame));
	assert.equal((await firstPicturePacket(result.bytes)).duration, 1);
	assert.ok(Math.max(...writes) <= SAMPLE_RATE_CONVERTER_BLOCK_FRAMES, `largest PCM block was ${String(Math.max(...writes))} frames`);
	if (inputRate === 44_100) {
		cancelDuringPadding = true;
		currentFrame = 0;
		writes.length = 0;
		await assert.rejects(encodeBundledVideoDelivery(request, plan, () => Promise.resolve(picture)), error => error === cancellation);
		assert.equal(writes.length, 2);
		assert.ok(writes[0]! >= mixFrames && writes[0]! <= mixFrames + 2);
		assert.equal(writes[1], SAMPLE_RATE_CONVERTER_BLOCK_FRAMES);
		assert.equal(currentFrame, writes[0]! + writes[1]!);
		assert.equal(cleanups, 1);
	}
});

test('bundled video reads exact consecutive AC-3 blocks and keeps all coded packets', async context => {
	const fixture = await encodeFixturePicture();
	const original = new Uint8Array(await nativeDolbyFixture('ac3').arrayBuffer());
	const frame = readAc3Syncframe(original);
	assert.ok(frame);
	const repeat = 256;
	const frameCount = repeat * original.length / frame.byteLength;
	const audio = new Blob(Array.from({ length: repeat }, () => original));
	const slices: [number, number][] = [];
	const readSlice = audio.slice.bind(audio);
	const observation = context.mock.method(audio, 'slice', (start = 0, end = audio.size) => {
		const result = readSlice(start, end);
		slices.push([start, start + result.size]);
		return result;
	});
	const request = {
		format: 'mp4', codec: 'ac3', picture: new Blob([fixture.bytes]), audio, width: 64, height: 32,
		frameRate: { num: 30, den: 1 }, videoFrameCount: 1, channelCount: frame.channelCount,
		frameCount: frameCount * AC3_FRAME_SAMPLES - AC3_ENCODER_DELAY, maximumOutputBytes: 2 * 1024 * 1024,
	} as const;
	const blob = globalThis.Blob;
	let copiedMovieBytes = 0;
	globalThis.Blob = new Proxy(blob, {
		construct(target, argumentsList, newTarget) {
			const parts: unknown = argumentsList[0];
			if (Array.isArray(parts)) for (const part of parts as readonly unknown[]) {
				if (!ArrayBuffer.isView(part) || part.byteLength < 8) continue;
				const view = new DataView(part.buffer, part.byteOffset, part.byteLength);
				if (view.getUint32(4) === 0x66747970) copiedMovieBytes += part.byteLength;
			}
			return Reflect.construct(target, argumentsList, newTarget) as Blob;
		},
	});
	const bytes = await muxSoundscaperVideoAudio(request).finally(() => {
		globalThis.Blob = blob;
		observation.mock.restore();
	});
	const packets = await audioPacketBytes(bytes, 'ac-3');
	assert.equal(packets.length, frameCount);
	assert.deepEqual(Buffer.concat(packets), Buffer.from(await audio.arrayBuffer()));
	let next = 0;
	for (const [start, end] of slices) {
		assert.equal(start, next, 'block reads must neither overlap nor skip stored bytes');
		assert.equal((end - start) % frame.byteLength, 0);
		assert.ok(end - start <= 64 * 1024);
		next = end;
	}
	assert.equal(next, audio.size);
	assert.ok(slices.length > 2);
	const abort = new AbortController();
	const cancellation = new DOMException('Cancel after movie finalization.', 'AbortError');
	const finalize = Output.prototype.finalize;
	const cancelAtFinalization = context.mock.method(Output.prototype, 'finalize', async function (this: Output) {
		await finalize.call(this);
		abort.abort(cancellation);
	});
	try { await assert.rejects(muxSoundscaperVideoAudio({ ...request, signal: abort.signal }), error => error === cancellation); }
	finally { cancelAtFinalization.mock.restore(); }
	const reading = new AbortController();
	const cancelledRead = new DOMException('Cancel while reading the first encoded audio block.', 'AbortError');
	const retiredAudio = context.mock.method(audio, 'slice', (start = 0, end = audio.size) => {
		assert.equal(start, 0);
		const chunk = readSlice(start, end);
		const read = chunk.arrayBuffer.bind(chunk);
		context.mock.method(chunk, 'arrayBuffer', async () => {
			const bytes = await read();
			reading.abort(cancelledRead);
			new Uint8Array(bytes)[0] = 0;
			return bytes;
		});
		return chunk;
	});
	try { await assert.rejects(muxSoundscaperVideoAudio({ ...request, signal: reading.signal }), error => error === cancelledRead); }
	finally { retiredAudio.mock.restore(); }
	await assert.rejects(muxSoundscaperVideoAudio({ ...request, audio: audio.slice(0, -1) }), /AC-3 packets do not match/u);
	assert.equal(copiedMovieBytes, 0, 'writing the audio presentation edit should not copy the finished movie');
});

test('bundled video opens the direct sink only after its complete AVC and AAC mux', async () => {
	const rate = { num: 30, den: 1 };
	const project = createSoundscaperProject({
		id: 'direct-sink', title: 'Direct sink', sampleRate: 48_000,
		sources: [createVideoSource({
			id: 'video', name: 'Picture', storageKey: 'video', mimeType: 'video/mp4', contentSha256: '19'.repeat(32),
			frameCount: 1_600, sampleFrameCount: 1_600, sourceFrameCount: 1, frameRate: rate, width: 64, height: 32,
		})],
		clips: [{ kind: 'video', id: 'clip', sourceId: 'video', title: 'Picture', sequenceId: 'main-sequence',
			sequenceStartFrame: 0, sequenceFrameCount: 1, sourceInFrame: 0, sourceFrameCount: 1, retimeMap: null }],
		tracks: [createVideoTrack({ id: 'track', clipIds: ['clip'] })],
		sequences: [{ id: 'main-sequence', rate, trackIds: ['track'] }], primarySequenceId: 'main-sequence',
	});
	const picture = await encodeFixturePicture();
	const cause = new Error('Picture encoding became unavailable.');
	const cleanupError = new Error('The scratch directory could not be retired.');
	const deliveryAbort = new AbortController();
	const cancellation = new DOMException('The delivery was cancelled.', 'AbortError');
	let pictureFailed = false;
	let audioClockChanged = false;
	let cleanupFails = false;
	let abortAfterAudio = false;
	let holdCleanup = false;
	const cleanupEntered = deferred<void>();
	const releaseCleanup = deferred<void>();
	let cleanups = 0;
	const strategy = createSoundscaperVideoExportStrategy(createSoundscaperProjectRuntimeSelection(), {
		async encodeOffline(request) {
			assert.equal(request.audioMix, undefined);
			if (pictureFailed) throw cause;
			return { ...picture, outputChunkCount: 3 };
		},
		async encodeOfflineToSink() { assert.fail('Bundled audio must mux before direct publication.'); },
	} satisfies SoundscaperVideoExportStrategyDependencies);
	const exportProject = strategy.createExportProject({ canonicalProject: project, delivery: { project,
		audioRenderedFallback: null, videoRenderedFallback: null, requiredAudioSourceIds: [], requiredVideoSourceIds: [] } });
	const plan = strategy.createPlan({ canonicalProject: project, exportProject, format: 'mp4', range: 'project',
		includeAudio: true, canvas: undefined, bundledAudioCodec: 'aac' });
	assert.ok(plan);
	assert.equal(plan.outputFrameCount, 1);
	const audio = Uint8Array.from(aacLcM4a48_000Fixture());
	const request = {
		canonicalProject: project, exportProject, plan, timingBySourceId: new Map(),
		videoBlobs: new Map([['video', new Blob([picture.bytes])]]),
		audioMix: new Blob([Uint8Array.from(encodeWav([new Float32Array(1_600), new Float32Array(1_600)], { sampleRate: 48_000, float: true }))]),
		editorFfmpeg: {
			[DESKTOP_MAIN_AUDIO_CODEC_RUNTIME_MARKER]: true,
			async preparePcmStream() {
				return {
					async encode(produce: DesktopPcmStreamProducer): Promise<DesktopAudioStreamFileResult> {
						let frames = 0;
						await produce(async channels => { frames += channels[0]?.length ?? 0; });
						assert.equal(frames, 1_600);
						if (abortAfterAudio) deliveryAbort.abort(cancellation);
						const encoded = audioClockChanged ? Uint8Array.from(aacLcM4a44_100Fixture()) : audio;
						return { blob: new Blob([encoded]), bytes: null, extension: '.m4a', mimeType: 'audio/mp4', async cleanup() {
							cleanups++;
							if (holdCleanup) {
								cleanupEntered.resolve();
								await releaseCleanup.promise;
							}
							if (cleanupFails) throw cleanupError;
						} };
					},
				};
			},
		},
		webCodecs: null, signal: deliveryAbort.signal, assertCurrent() { deliveryAbort.signal.throwIfAborted(); }, maximumOutputBytes: 64_000,
	};
	const chunks: Uint8Array[] = [];
	const mutations: unknown[] = [];
	const sink: FfmpegOutputSink<Buffer> = {
		async open(length) { assert.equal(cleanups, 1); mutations.push(length); },
		async write(chunk) { chunks.push(chunk); },
		async close() { return Buffer.concat(chunks); },
		async abort(error) { mutations.push(error); },
	};
	const result = await strategy.encodeToSink(request, sink);
	assert.equal(result.output.byteLength, result.byteLength);
	assert.equal(chunks.length, 1);
	assert.equal(result.chunkCount, 1);
	assert.deepEqual(await aacPacketBytes(result.output), await aacPacketBytes(audio));
	assert.deepEqual(mutations, [result.byteLength]);
	pictureFailed = true;
	await assert.rejects(strategy.encodeToSink(request, sink), error => error === cause);
	assert.deepEqual(mutations, [result.byteLength, cause]);

	pictureFailed = false;
	audioClockChanged = true;
	cleanupFails = true;
	await assert.rejects(strategy.encodeToSink(request, sink), (error: unknown) => {
		assert.ok(error instanceof AggregateError);
		const [primary, cleanup]: unknown[] = error.errors;
		assert.ok(primary instanceof Error);
		assert.match(primary.message, /did not produce the admitted video audio track/u);
		assert.equal(cleanup, cleanupError);
		assert.equal(mutations.at(-1), error);
		return true;
	});
	assert.equal(cleanups, 2);
	audioClockChanged = false;
	await assert.rejects(strategy.encodeToSink(request, sink), error => error === cleanupError);
	assert.equal(cleanups, 3);
	assert.equal(mutations.at(-1), cleanupError);

	abortAfterAudio = true;
	await assert.rejects(strategy.encodeToSink(request, sink), (error: unknown) => {
		assert.ok(error instanceof AggregateError);
		assert.equal(error.name, 'AbortError');
		assert.deepEqual(error.errors, [cancellation, cleanupError]);
		assert.equal(mutations.at(-1), error);
		return true;
	});
	assert.equal(cleanups, 4);
	assert.equal(chunks.length, 1);

	cleanupFails = false;
	abortAfterAudio = false;
	holdCleanup = true;
	const lateAbort = new AbortController();
	const lateReason = new DOMException('Cancel while retiring the complete native audio result.', 'AbortError');
	const pending = strategy.encode({ ...request, signal: lateAbort.signal, assertCurrent() {} });
	const rejected = assert.rejects(pending, error => error === lateReason);
	await cleanupEntered.promise;
	lateAbort.abort(lateReason);
	releaseCleanup.resolve();
	await rejected;
	assert.equal(cleanups, 5);
});

function aacPacketBytes(bytes: Uint8Array): Promise<Uint8Array[]> {
	return audioPacketBytes(bytes, 'mp4a.40.2');
}

async function audioPacketBytes(bytes: Uint8Array, codec: string): Promise<Uint8Array[]> {
	const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(new Blob([Uint8Array.from(bytes)])) });
	try {
		const track = await input.getPrimaryAudioTrack();
		assert.ok(track);
		assert.equal((await track.getDecoderConfig())?.codec, codec);
		const packets: Uint8Array[] = [];
		for await (const packet of new EncodedPacketSink(track).packets()) packets.push(packet.data);
		return packets;
	} finally { input.dispose(); }
}

async function firstPicturePacket(bytes: Uint8Array): Promise<EncodedPacket> {
	const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(new Blob([Uint8Array.from(bytes)])) });
	try {
		const track = await input.getPrimaryVideoTrack();
		assert.ok(track);
		const packet = await new EncodedPacketSink(track).getFirstPacket();
		assert.ok(packet);
		return packet;
	} finally { input.dispose(); }
}

async function encodeFixturePicture(timing?: Readonly<{ duration: number; frameRate: number }>) {
	const original = new Input({ formats: ALL_FORMATS, source: new BlobSource(unequalAvPreviewFixture(2)) });
	const video = await original.getPrimaryVideoTrack();
	assert.ok(video);
	const packet = await new EncodedPacketSink(video).getFirstPacket();
	const decoderConfig = await video.getDecoderConfig();
	assert.ok(packet && decoderConfig);
	const pictureTarget = new BufferTarget();
	const picture = new Output({ target: pictureTarget, format: new Mp4OutputFormat() });
	const source = new EncodedVideoPacketSource('avc');
	picture.addVideoTrack(source, { frameRate: timing?.frameRate ?? 30 });
	await picture.start();
	await source.add(timing ? new EncodedPacket(packet.data, packet.type, packet.timestamp, timing.duration) : packet, { decoderConfig });
	source.close();
	await picture.finalize();
	original.dispose();
	assert.ok(pictureTarget.buffer);
	const bytes = new Uint8Array(pictureTarget.buffer);
	return { bytes, byteLength: bytes.byteLength, videoEncoder: 'ffmpeg', format: 'mp4', extension: '.mp4', mimeType: 'video/mp4',
		frameCount: 1, rgbaChunkCount: 1, outputChunkCount: 1 } as const;
}
