/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	isWmvExportFormat, wmvVideoBitrate,
	MAXIMUM_LEGACY_VIDEO_PREFIX_BYTES, WMV_MAXIMUM_AUDIO_PACKET_FRAMES, WMV_MAXIMUM_OUTPUT_PACKET_BYTES,
	type WmvAudioGeometry, type WmvGeometry,
} from './wmv-profile.ts';
import { LEGACY_VIDEO_MEMORY_BYTES, openWmvRuntime } from './wmv-runtime.ts';
import { assertBundledVideoAudio, assertBundledVideoFrameCount, assertBundledVideoGeometry, isBundledVideoDelivery, type BundledVideoDelivery } from './bundled-video-delivery.ts';
import { LEGACY_VIDEO_DELIVERIES, PAL_DV_AUDIO_FRAMES_PER_PICTURE, PAL_DV_BYTES_PER_PICTURE } from './legacy-video-delivery.ts';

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

export async function openBundledVideoEncodeSession(
	request: BundledVideoEncodeRequest, load: () => Promise<Uint8Array>,
): Promise<BundledVideoEncodeSession> {
	const { width, height, frameRate, frameCount, format, quality, sampleRate, channelCount, audioFrames } = request;
	if (!isBundledVideoDelivery(format) || !['draft', 'balanced', 'high'].includes(quality)) throw new RangeError('Legacy video export has invalid settings.');
	assertBundledVideoGeometry(format, request);
	assertBundledVideoFrameCount(frameCount, frameRate);
	if (channelCount !== 0) {
		assertBundledVideoAudio(format, request);
		if (!Number.isSafeInteger(audioFrames) || audioFrames < 1 || audioFrames > 3600 * sampleRate) {
			throw new RangeError('WMV audio has an invalid duration.');
		}
	} else if (sampleRate !== 0 || audioFrames !== 0) throw new RangeError('Picture-only export requires an empty audio configuration.');
	const dvAudioPadding = format === 'dv' && channelCount > 0
		? frameCount * PAL_DV_AUDIO_FRAMES_PER_PICTURE - audioFrames : 0;
	if (dvAudioPadding < 0 || dvAudioPadding >= PAL_DV_AUDIO_FRAMES_PER_PICTURE) {
		throw new RangeError('PAL DV audio must cover the selected pictures up to the final frame boundary.');
	}
	const options = isWmvExportFormat(format) ? {} : { maximumMemory: LEGACY_VIDEO_MEMORY_BYTES };
	const { memory, call, allocate } = await openWmvRuntime(load, options);
	const code = format === 'wmv7' ? 7 : format === 'wmv8' ? 8 : LEGACY_VIDEO_DELIVERIES[format].code;
	const handle = call('open', code, width, height, frameRate.num, frameRate.den,
		wmvVideoBitrate(request, quality), frameCount, sampleRate, channelCount, audioFrames + dvAudioPadding);
	if (!handle) throw new Error('The bundled legacy video encoder refused the export settings.');
	const frameBytes = width * height * 4;
	const audioFrameBytes = channelCount * 4;
	let inputPointer = 0, outputPointer = 0;
	let suppliedPictures = 0, suppliedAudio = 0, writtenBytes = 0;
	let closed = false, finished = false;
	try {
		inputPointer = allocate(Math.max(frameBytes, WMV_MAXIMUM_AUDIO_PACKET_FRAMES * audioFrameBytes));
		outputPointer = allocate(WMV_MAXIMUM_OUTPUT_PACKET_BYTES);
	} catch (error) { close(); throw error; }
	return Object.freeze({
		video(input: Uint8Array) {
			if (input.byteLength !== frameBytes) throw new RangeError('The WMV picture has an incorrect byte length.');
			assertOpen();
			if (suppliedPictures >= frameCount) throw new RangeError('Legacy video received more pictures than declared.');
			const bytes = runNative(() => write('video', input, frameBytes));
			suppliedPictures++;
			return bytes;
		},
		audio(input: Uint8Array) {
			const frames = input.byteLength / audioFrameBytes;
			assertOpen();
			if (!Number.isSafeInteger(frames) || frames < 1 || frames > WMV_MAXIMUM_AUDIO_PACKET_FRAMES || frames > audioFrames - suppliedAudio) {
				throw new RangeError('The WMV audio packet has an incorrect byte length.');
			}
			const bytes = runNative(() => write('audio', input, frames));
			suppliedAudio += frames;
			return bytes;
		},
		finish() {
			assertOpen();
			if (suppliedPictures !== frameCount || suppliedAudio !== audioFrames) {
				throw new RangeError('The bundled legacy video encoder has incomplete input.');
			}
			return runNative(() => {
				if (dvAudioPadding > 0) {
					new Uint8Array(memory.buffer, inputPointer, dvAudioPadding * audioFrameBytes).fill(0);
					if (call('audio', handle, inputPointer, dvAudioPadding) !== 1) throw new Error('PAL DV audio padding failed.');
				}
				if (call('finish', handle) !== 1) throw new Error('The bundled legacy video encoder could not finalize the file.');
				const bytes = readOutput();
				if (format === 'dv' && writtenBytes !== frameCount * PAL_DV_BYTES_PER_PICTURE) {
					throw new Error('The PAL DV encoder did not emit every declared picture.');
				}
				finished = true;
				return Object.freeze({ bytes, prefix: take('prefix', MAXIMUM_LEGACY_VIDEO_PREFIX_BYTES) });
			});
		},
		close,
	});

	function write(operation: 'video' | 'audio', input: Uint8Array, count: number): Uint8Array<ArrayBuffer> {
		new Uint8Array(memory.buffer, inputPointer, input.byteLength).set(input);
		if (call(operation, handle, inputPointer, count) !== 1) throw new Error(`The WMV encoder could not write ${operation}.`);
		return readOutput();
	}
	function readOutput(): Uint8Array<ArrayBuffer> {
		const bytes = take('read', WMV_MAXIMUM_OUTPUT_PACKET_BYTES);
		writtenBytes += bytes.byteLength;
		return bytes;
	}
	function runNative<Result>(operation: () => Result): Result {
		try { return operation(); }
		catch (error) {
			try { close(); } catch { /* Preserve the codec error if cleanup also fails. */ }
			throw error;
		}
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
