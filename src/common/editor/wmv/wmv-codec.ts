/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	assertWmvAudioGeometry, assertWmvGeometry, isWmvExportFormat, wmvVideoBitrate,
	WMV_MAXIMUM_AUDIO_PACKET_FRAMES, WMV_MAXIMUM_OUTPUT_PACKET_BYTES,
	type WmvAudioGeometry, type WmvExportFormat, type WmvGeometry,
} from './wmv-profile.ts';
import { WMV_PAYLOAD_BYTES, WMV_PAYLOAD_SHA256 } from './wmv-payload-evidence.ts';

export interface WmvEncodeRequest extends WmvGeometry, WmvAudioGeometry {
	readonly format: WmvExportFormat;
	readonly frameCount: number;
	readonly audioFrames: number;
	readonly quality: 'draft' | 'balanced' | 'high';
}

export interface WmvEncodeSession {
	video(input: Uint8Array): Uint8Array<ArrayBuffer>;
	audio(input: Uint8Array): Uint8Array<ArrayBuffer>;
	finish(): Readonly<{ bytes: Uint8Array<ArrayBuffer>; prefix: Uint8Array<ArrayBuffer> }>;
	close(): void;
}

const INITIAL_MEMORY_BYTES = 16 * 1024 * 1024;
const MAXIMUM_MEMORY_BYTES = 128 * 1024 * 1024;
const MAXIMUM_PREFIX_BYTES = 4096;

export async function openWmvEncodeSession(
	request: WmvEncodeRequest, load: () => Promise<Uint8Array>,
): Promise<WmvEncodeSession> {
	const { width, height, frameRate, frameCount, format, quality, sampleRate, channelCount, audioFrames } = request;
	assertWmvGeometry(request);
	if (!isWmvExportFormat(format) || !['draft', 'balanced', 'high'].includes(quality)
		|| !Number.isSafeInteger(frameCount) || frameCount < 1 || frameCount > 3600 * frameRate.num / frameRate.den) {
		throw new RangeError('WMV export has invalid settings or exceeds one hour.');
	}
	if (channelCount !== 0) {
		assertWmvAudioGeometry(request);
		if (!Number.isSafeInteger(audioFrames) || audioFrames < 1 || audioFrames > 3600 * sampleRate) {
			throw new RangeError('WMV audio has an invalid duration.');
		}
	} else if (sampleRate !== 0 || audioFrames !== 0) throw new RangeError('Video-only WMV requires an empty audio configuration.');
	const { memory, call, allocate } = await openWmvRuntime(load);
	const handle = call('open', format === 'wmv7' ? 7 : 8, width, height, frameRate.num, frameRate.den,
		wmvVideoBitrate(request, quality), frameCount, sampleRate, channelCount, audioFrames);
	if (!handle) throw new Error('The bundled WMV encoder refused the export settings.');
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
			if (call('finish', handle) !== 1) throw new Error('The WMV encoder could not finalize the ASF file.');
			finished = true;
			return Object.freeze({ bytes: take('read', WMV_MAXIMUM_OUTPUT_PACKET_BYTES), prefix: take('prefix', MAXIMUM_PREFIX_BYTES) });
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

async function openWmvRuntime(load: () => Promise<Uint8Array>) {
	const bytes = Uint8Array.from(await load());
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
	if (bytes.byteLength !== WMV_PAYLOAD_BYTES
		|| Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') !== WMV_PAYLOAD_SHA256) {
		throw new Error('The WMV payload failed authentication.');
	}
	const module = await WebAssembly.compile(bytes);
	const denied = () => 8; // WASI EBADF. No host files, environment, or system clock are available.
	const trap = () => { throw new Error('The WMV payload aborted.'); };
	const imports: WebAssembly.Imports = {
		env: { emscripten_notify_memory_growth() {}, _tzset_js: trap },
		wasi_snapshot_preview1: { fd_close: denied, fd_seek: denied, fd_write: denied, fd_read: denied,
			fd_fdstat_get: denied, clock_time_get: denied, proc_exit: trap, environ_sizes_get: denied, environ_get: denied },
	};
	for (const { module: namespace, name, kind } of WebAssembly.Module.imports(module)) {
		if (kind !== 'function' || !Object.hasOwn(imports[namespace] ?? {}, name)) {
			throw new Error('The WMV payload requests an unsupported host import.');
		}
	}
	const { exports } = await WebAssembly.instantiate(module, imports);
	const { memory, _initialize: initialize } = exports;
	if (!(memory instanceof WebAssembly.Memory) || memory.buffer.byteLength !== INITIAL_MEMORY_BYTES || typeof initialize !== 'function') {
		throw new Error('The WMV payload has an invalid runtime interface.');
	}
	initialize();
	function call(name: string, ...args: number[]): number {
		const operation = exports[`scv_${name}`];
		if (typeof operation !== 'function') throw new Error(`The WMV payload is missing ${name}.`);
		const result = (operation as (...values: number[]) => number)(...args);
		if (memory instanceof WebAssembly.Memory && memory.buffer.byteLength > MAXIMUM_MEMORY_BYTES) {
			throw new Error('The WMV payload exceeded its memory bound.');
		}
		return result;
	}
	return {
		memory, call,
		allocate(length: number) {
			const pointer = call('allocate', length);
			if (pointer <= 0 || pointer + length > memory.buffer.byteLength) throw new Error('The WMV buffer allocation failed.');
			return pointer;
		},
	};
}
