/* SPDX-License-Identifier: AGPL-3.0-only */

import { LARGE_AUDIO_DURATION_SECONDS, LARGE_AUDIO_FILE_BYTES, LARGE_AUDIO_PCM_CHUNK_FRAMES } from '../large-audio-policy.ts';
import { assertBundledWmaSource, inspectWmaAsfHeader, wmaAsfHeaderByteLength } from './wma-asf.ts';
import { validateWmaExportProfile } from './wma-export-profile.ts';
import { WMA_PAYLOAD_BYTES, WMA_PAYLOAD_SHA256 } from './wma-payload-evidence.ts';

type ReadInput = (offset: number, length: number) => Uint8Array;
export type LoadWmaPayload = () => Promise<Uint8Array>;
const PACKET_BYTES = 1024 * 1024;
const MAX_MEMORY = 64 * PACKET_BYTES;
const INITIAL_MEMORY = 8 * PACKET_BYTES;

export interface WmaDecodeSession {
	readonly sampleRate: number;
	readonly channelCount: number;
	readonly durationSeconds: number;
	read(): Float32Array<ArrayBuffer> | null;
	close(): void;
}

export interface WmaEncodeSession {
	write(input: Uint8Array, frames: number): Uint8Array<ArrayBuffer>;
	finish(): Readonly<{ bytes: Uint8Array<ArrayBuffer>; prefixPatch: Uint8Array<ArrayBuffer> }>;
	close(): void;
}

export async function openWmaDecodeSession(
	fileBytes: number, readInput: ReadInput, loadPayload: LoadWmaPayload,
): Promise<WmaDecodeSession> {
	if (!Number.isSafeInteger(fileBytes) || fileBytes < 80 || fileBytes > LARGE_AUDIO_FILE_BYTES) {
		throw new RangeError('The WMA input exceeds its byte bound.');
	}
	const headerLength = wmaAsfHeaderByteLength(readInput(0, 30));
	const source = inspectWmaAsfHeader(readInput(0, headerLength + 50), fileBytes);
	assertBundledWmaSource(source);
	const runtime = await openRuntime(loadPayload, readInput);
	const { sampleRate, channelCount, durationSeconds } = source;
	const handle = runtime.call('decode_open', fileBytes, source.tag, sampleRate, channelCount);
	if (!handle) throw new Error('The WMA decoder refused the ASF stream.');
	let output = 0;
	try { output = runtime.allocate(PACKET_BYTES); }
	catch (error) { runtime.call('decode_close', handle); throw error; }
	let closed = false;
	let finished = false;
	let framesRead = 0;
	return Object.freeze({
		sampleRate, channelCount, durationSeconds,
		read(): Float32Array<ArrayBuffer> | null {
			if (closed) throw new Error('The WMA decoder is closed.');
			if (finished) return null;
			const frames = runtime.call('decode_read', handle, output, PACKET_BYTES / 4);
			if (frames === 0) { finished = true; return null; }
			framesRead += frames;
			if (frames < 0 || frames > PACKET_BYTES / 4 / channelCount
				|| framesRead > Math.ceil((durationSeconds + 1) * sampleRate)) throw new Error('The WMA stream returned invalid PCM.');
			const pcm = new Float32Array(runtime.memory.buffer, output, frames * channelCount);
			for (let index = 0; index < pcm.length; index++) {
				if (!Number.isFinite(pcm[index])) throw new Error('The WMA stream returned non-finite PCM.');
			}
			return pcm.slice();
		},
		close() {
			if (closed) return;
			closed = true;
			runtime.call('free', output);
			runtime.call('decode_close', handle);
		},
	});
}

export async function openWmaEncodeSession(
	request: Readonly<{ frameCount: number; channelCount: number; sampleRate: number; bitrateKbps: number }>,
	loadPayload: LoadWmaPayload,
): Promise<WmaEncodeSession> {
	const { frameCount, channelCount, sampleRate, bitrateKbps } = request;
	validateWmaExportProfile(sampleRate, channelCount, bitrateKbps);
	if (!Number.isSafeInteger(frameCount) || frameCount < 1 || frameCount > sampleRate * LARGE_AUDIO_DURATION_SECONDS) {
		throw new RangeError('The WMA export exceeds the one-hour duration limit.');
	}
	const runtime = await openRuntime(loadPayload);
	const handle = runtime.call('stream_open', frameCount, channelCount, sampleRate, bitrateKbps, 0);
	if (!handle) throw new Error('The WMA encoder refused the export settings.');
	let inputPointer = 0;
	let outputPointer = 0;
	let closed = false;
	let finished = false;
	let written = 0;
	try {
		inputPointer = runtime.allocate(LARGE_AUDIO_PCM_CHUNK_FRAMES * channelCount * 4);
		outputPointer = runtime.allocate(PACKET_BYTES);
	} catch (error) { close(); throw error; }
	return Object.freeze({
		write(input: Uint8Array, frames: number): Uint8Array<ArrayBuffer> {
			assertOpen();
			if (!Number.isSafeInteger(frames) || frames < 1 || frames > LARGE_AUDIO_PCM_CHUNK_FRAMES
				|| frames > frameCount - written || input.byteLength !== frames * channelCount * 4) {
				throw new RangeError('The WMA encoder PCM block has invalid geometry.');
			}
			const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
			for (let offset = 0; offset < input.byteLength; offset += 4) {
				if (!Number.isFinite(view.getFloat32(offset, true))) throw new RangeError('The WMA export includes non-finite PCM.');
			}
			new Uint8Array(runtime.memory.buffer, inputPointer, input.byteLength).set(input);
			if (runtime.call('stream_write', handle, inputPointer, frames) !== 1) throw new Error('The WMA encoder could not write PCM.');
			written += frames;
			return take('stream_read');
		},
		finish() {
			assertOpen();
			if (written !== frameCount || runtime.call('stream_finish', handle) !== 1) {
				throw new Error('The WMA encoder could not finalize the ASF file.');
			}
			finished = true;
			return Object.freeze({ bytes: take('stream_read'), prefixPatch: take('stream_patch') });
		},
		close,
	});
	function take(name: string): Uint8Array<ArrayBuffer> {
		const length = runtime.call(name, handle, outputPointer, PACKET_BYTES);
		if (length < 0 || length > PACKET_BYTES) throw new Error('The WMA encoder exceeded its output packet bound.');
		return new Uint8Array(runtime.memory.buffer, outputPointer, length).slice();
	}
	function assertOpen(): void {
		if (closed || finished) throw new Error('The WMA encoder is closed.');
	}
	function close(): void {
		if (closed) return;
		closed = true;
		runtime.call('free', outputPointer);
		runtime.call('free', inputPointer);
		runtime.call('stream_close', handle);
	}
}

async function openRuntime(loadPayload: LoadWmaPayload, readInput?: ReadInput) {
	const bytes = Uint8Array.from(await loadPayload());
	if (bytes.byteLength !== WMA_PAYLOAD_BYTES
		|| Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('') !== WMA_PAYLOAD_SHA256) {
		throw new Error('The WMA payload failed authentication.');
	}
	const module = await WebAssembly.compile(bytes);
	let readFailure: unknown;
	const read = (offset: number, pointer: number, length: number): number => {
		try {
			if (!readInput || offset < 0 || length < 1 || length > PACKET_BYTES
				|| pointer <= 0 || pointer + length > memory.buffer.byteLength) return -1;
			const input = readInput(offset, length);
			if (input.byteLength !== length) return -1;
			new Uint8Array(memory.buffer, pointer, length).set(input);
			return length;
		} catch (error) { readFailure = error; return -1; }
	};
	const imports = wasmImports(read);
	for (const { module: namespace, name, kind } of WebAssembly.Module.imports(module)) {
		if (kind !== 'function' || !Object.hasOwn(imports[namespace] ?? {}, name)) {
			throw new Error('The WMA payload requests an unsupported host import.');
		}
	}
	const instance = await WebAssembly.instantiate(module, imports);
	if (!(instance.exports.memory instanceof WebAssembly.Memory) || instance.exports.memory.buffer.byteLength !== INITIAL_MEMORY) {
		throw new Error('The WMA payload reports invalid memory.');
	}
	const memory = instance.exports.memory;
	const initialize = instance.exports._initialize;
	if (typeof initialize !== 'function') throw new Error('The WMA payload has no initializer.');
	initialize();
	function call(name: string, ...args: number[]): number {
		const operation = instance.exports[`scw_${name}`];
		if (typeof operation !== 'function') throw new Error(`The WMA payload is missing ${name}.`);
		const value = (operation as (...values: number[]) => number)(...args);
		if (readFailure !== undefined) {
			const failure = readFailure;
			readFailure = undefined;
			throw failure;
		}
		if (memory.buffer.byteLength > MAX_MEMORY) throw new Error('The WMA payload exceeded its memory bound.');
		return value;
	}
	return {
		memory, call,
		allocate(length: number) {
			const pointer = call('allocate', length);
			if (pointer <= 0 || pointer + length > memory.buffer.byteLength) throw new Error('The WMA buffer allocation failed.');
			return pointer;
		},
	};
}

function wasmImports(read: (offset: number, pointer: number, length: number) => number): WebAssembly.Imports {
	const denied = () => 8; // WASI EBADF, all file descriptors are closed.
	const trap = () => { throw new Error('The WMA payload aborted.'); };
	return {
		env: { scw_read: read, emscripten_notify_memory_growth() {}, _tzset_js: trap },
		wasi_snapshot_preview1: { fd_close: denied, fd_seek: denied, fd_write: denied, fd_read: denied,
			fd_fdstat_get: denied, clock_time_get: denied, proc_exit: trap, environ_sizes_get: denied, environ_get: denied },
	};
}
