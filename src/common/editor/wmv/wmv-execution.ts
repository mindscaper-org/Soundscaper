/* SPDX-License-Identifier: AGPL-3.0-only */

import { readVideoKeyframeAudioPcm, type VideoKeyframeAudioInputSource } from '../video-keyframe-audio-input.ts';
import { assertVideoKeyframeExportFrame, type VideoKeyframeExportFrameSource } from '../video-keyframe-export-frame-source.ts';
import { produceIntoExactVideoKeyframeRgbaAllocation } from '../video-keyframe-rgba-producer-guard.ts';
import type { VideoKeyframeVideoRgbaProducer } from '../video-keyframe-video-encoder.ts';
import type { VideoDeliveryQuality } from '../video-delivery-quality.ts';
import { validateWmvAsf, WMV_ASF_PREFIX_BYTES } from './wmv-asf.ts';
import { isWmvExportFormat, MAXIMUM_LEGACY_VIDEO_PREFIX_BYTES, WMV_MAXIMUM_AUDIO_PACKET_FRAMES, WMV_MAXIMUM_BYTES, WMV_MAXIMUM_OUTPUT_PACKET_BYTES } from './wmv-profile.ts';
import { assertBundledVideoAudio, assertBundledVideoGeometry, type BundledVideoDelivery } from './bundled-video-delivery.ts';
import { getVideoExportFormat } from '../video-export-formats.ts';
import { LEGACY_VIDEO_VERIFICATION_PREFIX_BYTES, validateLegacyVideoOutput } from './legacy-video-output.ts';
import { createBundledVideoWorkerClient } from './wmv-worker-client.ts';

interface BundledVideoExecutionRequest {
	readonly format: BundledVideoDelivery;
	readonly frameSource: VideoKeyframeExportFrameSource;
	readonly producer: VideoKeyframeVideoRgbaProducer;
	readonly quality: VideoDeliveryQuality;
	readonly audioSource?: VideoKeyframeAudioInputSource;
	readonly signal?: AbortSignal;
	readonly assertCurrent?: () => void;
}

export async function executeBundledVideoExport(request: BundledVideoExecutionRequest) {
	const { format, frameSource, producer, quality, audioSource } = request;
	const { width, height, frameRate } = frameSource.canvas;
	const { frameCount } = frameSource;
	const sampleRate = audioSource?.sampleRate ?? 0;
	const channelCount = audioSource?.channelCount ?? 0;
	const audioFrames = audioSource?.frameCount ?? 0;
	const geometry = { format, width, height, frameRate, frameCount, sampleRate, channelCount, audioFrames, quality };
	assertBundledVideoGeometry(format, geometry);
	if (audioSource) assertBundledVideoAudio(format, geometry);
	const signal = request.signal ?? new AbortController().signal;
	const worker = createBundledVideoWorkerClient(signal);
	const frameBytes = width * height * 4;
	const chunks: Uint8Array<ArrayBuffer>[] = [];
	let totalBytes = 0, audioOffset = 0, audioChunkCount = 0;
	let rgba = new Uint8Array(frameBytes);
	try {
		assertCurrent();
		if ((await worker.send({ type: 'open', request: geometry })).type !== 'opened') invalidResponse();
		for (let index = 0; index < frameCount; index++) {
			assertCurrent();
			const frame = frameSource.frame(index);
			assertVideoKeyframeExportFrame(frameSource, frame);
			await produceIntoExactVideoKeyframeRgbaAllocation(producer, frame, rgba, { signal }, frameBytes);
			assertCurrent();
			const response = await worker.send({ type: 'video', input: rgba });
			if (response.type !== 'video-packet') invalidResponse();
			append(response.bytes);
			rgba = response.input;
			if (audioSource) {
				const next = Math.round((index + 1) * frameRate.den * sampleRate / frameRate.num);
				await writeAudio(audioSource, Math.min(next, audioFrames));
			}
		}
		if (audioSource) await writeAudio(audioSource, audioFrames);
		const final = await worker.send({ type: 'finish' });
		assertCurrent();
		if (final.type !== 'finished' || final.prefix.byteLength > MAXIMUM_LEGACY_VIDEO_PREFIX_BYTES) invalidResponse();
		append(final.bytes);
		const descriptor = getVideoExportFormat(format);
		if (final.prefix.byteLength > totalBytes) invalidResponse();
		let replaced = final.prefix.byteLength;
		let firstRetained = 0;
		while (replaced > 0 && replaced >= chunks[firstRetained]!.byteLength) {
			replaced -= chunks[firstRetained++]!.byteLength;
		}
		const parts = final.prefix.byteLength > 0 ? [final.prefix] : [];
		if (firstRetained < chunks.length && replaced > 0) {
			parts.push(chunks[firstRetained++]!.subarray(replaced));
		}
		for (let index = firstRetained; index < chunks.length; index++) parts.push(chunks[index]!);
		const blob = new Blob(parts, { type: descriptor.mimeType });
		const wmv = isWmvExportFormat(format);
		const prefix = new Uint8Array(await blob.slice(0, wmv ? WMV_ASF_PREFIX_BYTES : LEGACY_VIDEO_VERIFICATION_PREFIX_BYTES).arrayBuffer());
		assertCurrent();
		if (wmv) validateWmvAsf(prefix, blob.size, { ...geometry, format });
		else validateLegacyVideoOutput(prefix, blob.size, format);
		return Object.freeze({
			blob, format, extension: `.${descriptor.extension}` as const, mimeType: descriptor.mimeType,
			videoEncoder: wmv ? 'bundled-wmv' as const : 'bundled-legacy-video' as const, codec: descriptor.videoCodec,
			frameCount, chunkCount: frameCount,
			...(audioSource ? { audioByteLength: audioSource.byteLength, audioChunkCount } : {}),
		});
	} finally { worker.dispose(); }

	async function writeAudio(source: VideoKeyframeAudioInputSource, end: number): Promise<void> {
		while (audioOffset < end) {
			assertCurrent();
			const frames = Math.min(end - audioOffset, WMV_MAXIMUM_AUDIO_PACKET_FRAMES);
			const input = await readVideoKeyframeAudioPcm(source, audioOffset, frames, signal);
			assertCurrent();
			const packet = await worker.send({ type: 'audio', input });
			if (packet.type !== 'audio-packet') invalidResponse();
			append(packet.bytes);
			audioChunkCount++;
			audioOffset += frames;
		}
	}
	function append(bytes: Uint8Array<ArrayBuffer>): void {
		if (!(bytes instanceof Uint8Array) || bytes.byteLength > WMV_MAXIMUM_OUTPUT_PACKET_BYTES) invalidResponse();
		totalBytes += bytes.byteLength;
		if (totalBytes > WMV_MAXIMUM_BYTES) throw new RangeError('Legacy video export exceeds its 512 MiB limit.');
		if (bytes.byteLength) chunks.push(bytes);
	}
	function assertCurrent(): void {
		signal.throwIfAborted();
		request.assertCurrent?.();
	}
}

function invalidResponse(): never {
	throw new Error('The WMV encoder worker returned an invalid response.');
}
