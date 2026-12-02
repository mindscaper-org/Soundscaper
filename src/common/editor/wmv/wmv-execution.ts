/* SPDX-License-Identifier: AGPL-3.0-only */

import { readVideoKeyframeAudioPcm, type VideoKeyframeAudioInputSource } from '../video-keyframe-audio-input.ts';
import { assertVideoKeyframeExportFrame, type VideoKeyframeExportFrameSource } from '../video-keyframe-export-frame-source.ts';
import { produceIntoExactVideoKeyframeRgbaAllocation } from '../video-keyframe-rgba-producer-guard.ts';
import type { VideoKeyframeVideoRgbaProducer } from '../video-keyframe-video-encoder.ts';
import type { VideoDeliveryQuality } from '../video-delivery-quality.ts';
import { validateWmvAsf, WMV_ASF_PREFIX_BYTES } from './wmv-asf.ts';
import { assertWmvAudioGeometry, assertWmvGeometry, WMV_MAXIMUM_AUDIO_PACKET_FRAMES,
	WMV_MAXIMUM_BYTES, WMV_MAXIMUM_OUTPUT_PACKET_BYTES, WMV_MIME_TYPE, type WmvExportFormat } from './wmv-profile.ts';
import { createWmvWorkerClient } from './wmv-worker-client.ts';

interface WmvExecutionRequest {
	readonly format: WmvExportFormat;
	readonly frameSource: VideoKeyframeExportFrameSource;
	readonly producer: VideoKeyframeVideoRgbaProducer;
	readonly quality: VideoDeliveryQuality;
	readonly audioSource?: VideoKeyframeAudioInputSource;
	readonly signal?: AbortSignal;
	readonly assertCurrent?: () => void;
}

export async function executeWmvExport(request: WmvExecutionRequest) {
	const { format, frameSource, producer, quality, audioSource } = request;
	const { width, height, frameRate } = frameSource.canvas;
	const { frameCount } = frameSource;
	const sampleRate = audioSource?.sampleRate ?? 0;
	const channelCount = audioSource?.channelCount ?? 0;
	const audioFrames = audioSource?.frameCount ?? 0;
	const geometry = { format, width, height, frameRate, frameCount, sampleRate, channelCount, audioFrames, quality };
	assertWmvGeometry(geometry);
	if (audioSource) assertWmvAudioGeometry(geometry);
	const signal = request.signal ?? new AbortController().signal;
	const worker = createWmvWorkerClient(signal);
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
			if (response.type !== 'packet' || response.input.byteLength !== frameBytes) invalidResponse();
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
		if (final.type !== 'finished' || final.prefix.byteLength > WMV_ASF_PREFIX_BYTES || !chunks[0]
			|| final.prefix.byteLength > chunks[0].byteLength) invalidResponse();
		append(final.bytes);
		chunks[0].set(final.prefix);
		const blob = new Blob(chunks, { type: WMV_MIME_TYPE });
		const prefix = new Uint8Array(await blob.slice(0, WMV_ASF_PREFIX_BYTES).arrayBuffer());
		assertCurrent();
		validateWmvAsf(prefix, blob.size, geometry);
		return Object.freeze({
			blob, format, extension: '.wmv' as const, mimeType: WMV_MIME_TYPE,
			videoEncoder: 'bundled-wmv' as const, codec: format === 'wmv7' ? 'wmv1' : 'wmv2',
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
			if (packet.type !== 'packet') invalidResponse();
			append(packet.bytes);
			audioChunkCount++;
			audioOffset += frames;
		}
	}
	function append(bytes: Uint8Array<ArrayBuffer>): void {
		if (!(bytes instanceof Uint8Array) || bytes.byteLength > WMV_MAXIMUM_OUTPUT_PACKET_BYTES) invalidResponse();
		totalBytes += bytes.byteLength;
		if (totalBytes > WMV_MAXIMUM_BYTES) throw new RangeError('WMV export exceeds its 512 MiB limit.');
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
