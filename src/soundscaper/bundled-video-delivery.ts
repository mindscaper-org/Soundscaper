/* SPDX-License-Identifier: AGPL-3.0-only */
import { ac3EncodeBitrate } from '../common/editor/ac3/ac3-syncframes.ts';
import { isDesktopMainAudioCodecRuntime } from '../common/editor/desktop-main-audio-codec-runtime-marker.ts';
import type { DesktopAudioCodecRuntime } from '../common/editor/desktop-audio-codec-runtime.ts';
import type { DesktopAudioStreamFileResult } from '../common/editor/desktop-audio-stream-encoder.ts';
import type { ProductVideoExportStrategyEncodeRequest } from '../common/editor/controller/export/product-video-export-strategy.ts';
import { inspectWavBlobPcm, streamWavBlobPcm } from '../common/editor/wav-import.js';
import type { WavPcmDescriptor } from '../common/editor/wav-pcm-chunk-reader.ts';
import { VIDEO_KEYFRAME_VIDEO_MAXIMUM_OUTPUT_BYTES } from '../common/editor/video-keyframe-video-output.ts';
import type { VideoKeyframeExportPlanV7 } from '../common/editor/video-keyframe-export-plan-v7.ts';
import type { VideoKeyframeVideoEncoderResult } from '../common/editor/video-keyframe-video-encoder.ts';
import { aggregateScapeErrors } from '../common/scape/abort.ts';
import { prepareSoundscaperVideoAudioMux, VIDEO_BUNDLED_AUDIO_SAMPLE_RATE } from './bundled-video-audio-mux.ts';
import { isSafeIntegerInRange } from '../common/foundation/safe-integer-range.ts';

const DIRECT_PCM_BLOCK_FRAMES = 8_192;

export async function encodeBundledVideoDelivery(
	request: ProductVideoExportStrategyEncodeRequest,
	plan: VideoKeyframeExportPlanV7,
	encodePicture: () => Promise<VideoKeyframeVideoEncoderResult>,
) {
	const { signal } = request;
	const assertCurrent = () => { signal?.throwIfAborted(); request.assertCurrent(); };
	const format = plan.format;
	const codec = plan.codecs.audio;
	if (!isDesktopMainAudioCodecRuntime(request.editorFfmpeg) || (format !== 'mp4' && format !== 'mov')
		|| (codec !== 'aac' && codec !== 'ac3') || !(request.audioMix instanceof Blob)) {
		throw new TypeError('Bundled video audio requires a desktop MP4 or MOV delivery with an admitted mix.');
	}
	const runtime = request.editorFfmpeg as DesktopAudioCodecRuntime;
	const audioMix = request.audioMix;
	assertCurrent();
	const descriptor = await inspectWavBlobPcm(audioMix, { signal }) as WavPcmDescriptor;
	assertCurrent();
	const { channelCount } = descriptor;
	const bitrate = codec === 'ac3' ? ac3EncodeBitrate(channelCount) : bundledAacVideoBitrate(channelCount);
	if (bitrate === undefined) throw new RangeError('The selected video audio codec does not support this channel layout. Choose mono or stereo.');
	const rate = VIDEO_BUNDLED_AUDIO_SAMPLE_RATE;
	const mixFrames = ceilRatio(BigInt(descriptor.frameCount) * BigInt(rate), BigInt(descriptor.sampleRate));
	const frameCount = Math.max(
		mixFrames,
		ceilRatio(BigInt(plan.outputFrameCount) * BigInt(rate) * BigInt(plan.canvas.frameRate.den), BigInt(plan.canvas.frameRate.num)),
	);
	const prepared = await runtime.preparePcmStream({ frameCount, channelCount, sampleRate: rate }, codec === 'ac3' ? 'ac3' : 'aac-m4a', {
		bitRate: bitrate, requireBundledAac: codec === 'aac', signal, assertCurrent,
		confirmFileSizeWarning: request.confirmFileSizeWarning,
	});
	assertCurrent();
	if (!prepared) throw new Error('The selected bundled video audio encoder is unavailable.');
	const picture = await encodePicture();
	assertCurrent();
	if (picture.format !== 'mp4') throw new Error('The picture encoder did not produce the admitted AVC delivery.');
	const mux = prepareSoundscaperVideoAudioMux(picture.bytes);
	let audio: DesktopAudioStreamFileResult | null = null;
	let result: VideoKeyframeVideoEncoderResult;
	try {
		audio = await prepared.encode(async (write) => {
			const conversion = descriptor.sampleRate === rate ? null : await import('../common/editor/sample-rate/converter.ts');
			assertCurrent();
			const pcmBlockFrames = conversion?.SAMPLE_RATE_CONVERTER_BLOCK_FRAMES ?? DIRECT_PCM_BLOCK_FRAMES;
			const resampler = conversion?.createSampleRateConverter(descriptor.sampleRate, rate, channelCount);
			try {
				await streamWavBlobPcm(audioMix, {
					descriptor, signal, chunkFrames: pcmBlockFrames,
					async onChunk(channels: readonly Float32Array[]) {
						assertCurrent();
						const converted = resampler?.push(channels) ?? channels;
						if (converted[0]?.length) await write(converted);
						assertCurrent();
					},
				});
				assertCurrent();
				// The resampler can emit a final sample past the nominal extent due to its fractional phase.
				// Allow one input frame at the destination clock before streaming silence.
				const resamplerTail = resampler ? Math.ceil(rate / descriptor.sampleRate) : 0;
				const finishFrames = mixFrames + Math.min(resamplerTail, frameCount - mixFrames);
				const tail = resampler?.finish(finishFrames);
				if (tail?.[0]?.length) await write(tail);
				assertCurrent();
				if (finishFrames < frameCount) {
					const blockFrames = Math.min(pcmBlockFrames, frameCount - finishFrames);
					const silence = Array.from({ length: channelCount }, () => new Float32Array(blockFrames));
					for (let offset = finishFrames; offset < frameCount; offset += blockFrames) {
						assertCurrent();
						const frames = Math.min(blockFrames, frameCount - offset);
						await write(frames === blockFrames ? silence : silence.map(plane => plane.subarray(0, frames)));
						assertCurrent();
					}
				}
			} finally { resampler?.close(); }
		});
		assertCurrent();
		const bytes = await mux({
			format, codec, width: plan.canvas.width, height: plan.canvas.height, frameRate: plan.canvas.frameRate,
			videoFrameCount: plan.outputFrameCount, audio: audio.blob,
			channelCount, frameCount, signal, assertCurrent, confirmFileSizeWarning: request.confirmFileSizeWarning,
			maximumOutputBytes: typeof request.maximumOutputBytes === 'number' ? request.maximumOutputBytes : VIDEO_KEYFRAME_VIDEO_MAXIMUM_OUTPUT_BYTES,
		});
		result = Object.freeze({ ...picture, format, bytes, byteLength: bytes.byteLength,
			extension: format === 'mp4' ? '.mp4' as const : '.mov' as const, mimeType: plan.mimeType });
	} catch (error) {
		try { await audio?.cleanup(); }
		catch (cleanup) { throw aggregateScapeErrors(error, [cleanup], 'Bundled video delivery and audio cleanup failed.'); }
		throw error;
	}
	await audio.cleanup();
	assertCurrent();
	return result;
}

function bundledAacVideoBitrate(channelCount: number): number | undefined {
	if (channelCount === 1) return 96;
	if (channelCount === 2) return 192;
	return channelCount >= 3 && channelCount <= 6 ? 320 : undefined;
}

function ceilRatio(numerator: bigint, denominator: bigint): number {
	const value = Number((numerator + denominator - 1n) / denominator);
	if (!isSafeIntegerInRange(value, 1)) throw new RangeError('Video audio duration exceeds the sample clock.');
	return value;
}
