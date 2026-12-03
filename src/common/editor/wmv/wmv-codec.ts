/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	isWmvExportFormat, wmvVideoBitrate,
	WMV_MAXIMUM_AUDIO_PACKET_FRAMES, WMV_MAXIMUM_OUTPUT_PACKET_BYTES,
	type WmvAudioGeometry, type WmvGeometry,
} from './wmv-profile.ts';
import { LEGACY_VIDEO_MEMORY_BYTES, openWmvRuntime } from './wmv-runtime.ts';
import { assertBundledVideoAudio, assertBundledVideoGeometry, isBundledVideoDelivery, type BundledVideoDelivery } from './bundled-video-delivery.ts';
import { LEGACY_VIDEO_DELIVERIES } from './legacy-video-delivery.ts';

export interface BundledVideoEncodeRequest extends WmvGeometry, WmvAudioGeometry {
	readonly format: BundledVideoDelivery;
	readonly frameCount: number;
	readonly audioFrames: number;
	readonly quality: 'draft' | 'balanced' | 'high';
}

export interface BundledVideoEncodeSession {
	video(input: Uint8Array): Uint8Array<ArrayBuffer>;
	audio(input: Uint8Array): Uint8Array<ArrayBuffer>;
	finish(): Readonly<{ bytes: Uint8Array<ArrayBuffer>; prefix: Uint8Array<ArrayBuffer> }>;
	close(): void;
}

export const MAXIMUM_LEGACY_VIDEO_PREFIX_BYTES = 64 * 1024;

export async function openBundledVideoEncodeSession(
	request: BundledVideoEncodeRequest, load: () => Promise<Uint8Array>,
): Promise<BundledVideoEncodeSession> {
	const { width, height, frameRate, frameCount, format, quality, sampleRate, channelCount, audioFrames } = request;
	if (!isBundledVideoDelivery(format) || !['draft', 'balanced', 'high'].includes(quality)
		|| !Number.isSafeInteger(frameCount) || frameCount < 1 || frameCount > 3600 * frameRate.num / frameRate.den) {
		throw new RangeError('Legacy video export has invalid settings or exceeds one hour.');
	}
	assertBundledVideoGeometry(format, request);
	if (channelCount !== 0) {
		assertBundledVideoAudio(format, request);
		if (!Number.isSafeInteger(audioFrames) || audioFrames < 1 || audioFrames > 3600 * sampleRate) {
			throw new RangeError('WMV audio has an invalid duration.');
		}
	} else if (sampleRate !== 0 || audioFrames !== 0) throw new RangeError('Picture-only export requires an empty audio configuration.');
	const options = isWmvExportFormat(format) ? {} : { maximumMemory: LEGACY_VIDEO_MEMORY_BYTES };
	const { memory, call, allocate } = await openWmvRuntime(load, options);
	const code = format === 'wmv7' ? 7 : format === 'wmv8' ? 8 : LEGACY_VIDEO_DELIVERIES[format].code;
	const handle = call('open', code, width, height, frameRate.num, frameRate.den,
		wmvVideoBitrate(request, quality), frameCount, sampleRate, channelCount, audioFrames);
	if (!handle) throw new Error('The bundled legacy video encoder refused the export settings.');
	const frameBytes = width * height * 4;
	const audioFrameBytes = channelCount * 4;
	let inputPointer = 0, outputPointer = 0;
	let closed = false, finished = false;
	try {
		inputPointer = allocate(Math.max(frameBytes, WMV_MAXIMUM_AUDIO_PACKET_FRAMES * audioFrameBytes));
		outputPointer = allocate(WMV_MAXIMUM_OUTPUT_PACKET_BYTES);
	} catch (error) { close(); throw error; }
	return Object.freeze({
		video(input: Uint8Array) {
			if (input.byteLength !== frameBytes) throw new RangeError('The WMV picture has an incorrect byte length.');
			return write('video', input, frameBytes);
		},
		audio(input: Uint8Array) {
			const frames = input.byteLength / audioFrameBytes;
			if (!Number.isSafeInteger(frames) || frames < 1 || frames > WMV_MAXIMUM_AUDIO_PACKET_FRAMES) {
				throw new RangeError('The WMV audio packet has an incorrect byte length.');
			}
			return write('audio', input, frames);
		},
		finish() {
			assertOpen();
			if (call('finish', handle) !== 1) throw new Error('The bundled legacy video encoder could not finalize the file.');
			finished = true;
			return Object.freeze({ bytes: take('read', WMV_MAXIMUM_OUTPUT_PACKET_BYTES), prefix: take('prefix', MAXIMUM_LEGACY_VIDEO_PREFIX_BYTES) });
		},
		close,
	});

	function write(operation: 'video' | 'audio', input: Uint8Array, count: number): Uint8Array<ArrayBuffer> {
		assertOpen();
		new Uint8Array(memory.buffer, inputPointer, input.byteLength).set(input);
		if (call(operation, handle, inputPointer, count) !== 1) throw new Error(`The WMV encoder could not write ${operation}.`);
		return take('read', WMV_MAXIMUM_OUTPUT_PACKET_BYTES);
	}
	function take(operation: 'read' | 'prefix', capacity: number): Uint8Array<ArrayBuffer> {
		const length = call(operation, handle, outputPointer, capacity);
		if (length < 0 || length > capacity) throw new Error('The WMV encoder exceeded its output packet bound.');
		return new Uint8Array(memory.buffer, outputPointer, length).slice();
	}
	function assertOpen(): void {
		if (closed || finished) throw new Error('The WMV encoder is closed.');
	}
	function close(): void {
		if (closed) return;
		closed = true;
		call('free', outputPointer);
		call('free', inputPointer);
		call('close', handle);
	}
}
