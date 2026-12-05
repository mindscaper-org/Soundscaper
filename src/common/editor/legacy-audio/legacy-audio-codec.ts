/* SPDX-License-Identifier: AGPL-3.0-only */

import { LARGE_AUDIO_DURATION_SECONDS, LARGE_AUDIO_FILE_BYTES, LARGE_AUDIO_PCM_CHUNK_FRAMES } from '../large-audio-policy.ts';
import { LEGACY_AUDIO_PAYLOAD_BYTES, LEGACY_AUDIO_PAYLOAD_SHA256 } from './legacy-audio-payload-evidence.ts';
import { readAfterLeadingId3Tags } from './legacy-audio-id3-prefix.ts';
import {
	legacyAudioExportFormatId, legacyAudioImportFormatId, validateLegacyAudioExportProfile,
	type LegacyAudioExportFormat, type LegacyAudioImportFormat,
} from './legacy-audio-profile.ts';

const PACKET_BYTES = 1024 * 1024;
const INITIAL_MEMORY = 16 * PACKET_BYTES;
export const LEGACY_AUDIO_INPUT_BYTES = LARGE_AUDIO_FILE_BYTES;
type ReadInput = (offset: number, length: number) => Uint8Array;
type LoadPayload = () => Promise<Uint8Array>;

export interface LegacyAudioDecoder {
	readonly sampleRate: number;
	readonly channelCount: number;
	read(): Float32Array<ArrayBuffer> | null;
	close(): void;
}

export async function openLegacyAudioDecoder(
	fileBytes: number, format: LegacyAudioImportFormat, readInput: ReadInput, loadPayload: LoadPayload,
): Promise<LegacyAudioDecoder> {
	const open = await createLegacyAudioDecoderOpener(fileBytes, format, readInput, loadPayload);
	return open();
}

/** Authenticate the payload once. Each probe or replay still owns an isolated decoder. */
export async function createLegacyAudioDecoderOpener(
	fileBytes: number, format: LegacyAudioImportFormat, readInput: ReadInput, loadPayload: LoadPayload,
): Promise<() => Promise<LegacyAudioDecoder>> {
	if (!Number.isSafeInteger(fileBytes) || fileBytes < 1 || fileBytes > LEGACY_AUDIO_INPUT_BYTES) {
		throw new RangeError('The built-in audio decoder accepts up to 1 GB.');
	}
	const formatId = legacyAudioImportFormatId(format);
	if (formatId < 1) throw new RangeError('The built-in audio decoder received an unsupported profile.');
	let start = 0;
	if (format === 'ape') {
		// The forced APE demuxer expects its signature at the input origin.
		const source = await readAfterLeadingId3Tags(readInput(0, Math.min(fileBytes, 10)), fileBytes, readInput);
		if (!source) throw new Error('The Monkey’s Audio ID3 prefix is invalid.');
		start = source.offset;
	}
	const module = await compileLegacyAudioPayload(loadPayload);
	const size = fileBytes - start;
	return () => openCompiledDecoder(module, size, formatId, (offset, length) => {
		if (offset > size || length > size - offset) throw new RangeError('The audio decoder requested an out-of-range read.');
		return readInput(start + offset, length);
	});
}

async function openCompiledDecoder(module: WebAssembly.Module, fileBytes: number, formatId: number, readInput: ReadInput): Promise<LegacyAudioDecoder> {
	const runtime = await openRuntime(module, readInput);
	let closed = false;
	let finished = false;
	let framesRead = 0;
	try {
		if (runtime.call('decode_open', formatId, fileBytes) !== 1) throw new Error('The built-in audio decoder refused the selected file.');
		const sampleRate = runtime.call('decode_rate');
		const channelCount = runtime.call('decode_channels');
		const pointer = runtime.call('samples');
		if (sampleRate < 8000 || sampleRate > 192_000 || channelCount < 1 || channelCount > 8
			|| pointer <= 0 || pointer % Float32Array.BYTES_PER_ELEMENT || pointer + PACKET_BYTES > runtime.memory.buffer.byteLength) {
			throw new RangeError('The built-in audio decoder reported invalid PCM geometry.');
		}
		return Object.freeze({
			sampleRate, channelCount, close,
			read(): Float32Array<ArrayBuffer> | null {
				if (closed) throw new Error('The audio decoder is closed.');
				if (finished) return null;
				try {
					const frames = runtime.call('decode_read');
					if (frames === 0) { finished = true; return null; }
					framesRead += frames;
					const sampleCount = frames * channelCount;
					if (frames < 0 || sampleCount > PACKET_BYTES / 4 || framesRead > sampleRate * LARGE_AUDIO_DURATION_SECONDS) {
						throw new Error('The built-in audio decoder returned invalid PCM or exceeded its one-hour limit.');
					}
					const pcm = new Float32Array(runtime.memory.buffer, pointer, sampleCount).slice();
					if (!pcm.every(Number.isFinite)) throw new Error('The audio file decoded to non-finite PCM.');
					return pcm;
				} catch (error) { return rejectOperation(error); }
			},
		});
	} catch (error) { return rejectOperation(error); }

	function close(): void {
		if (closed) return;
		closed = true;
		runtime.call('decode_close');
	}

	function rejectOperation(error: unknown): never {
		try { close(); }
		catch (cleanup) {
			throw new AggregateError([error, cleanup], 'The audio decoder failed and could not close.', { cause: cleanup });
		}
		throw error;
	}
}

export interface LegacyAudioEncoder {
	write(input: Uint8Array, frames: number): Uint8Array<ArrayBuffer>;
	finish(): Uint8Array<ArrayBuffer>;
	close(): void;
}

export async function openLegacyAudioEncoder(request: Readonly<{
	format: LegacyAudioExportFormat;
	sampleRate: number;
	channelCount: number;
	frameCount: number;
	bitrateKbps: number;
}>, loadPayload: LoadPayload): Promise<LegacyAudioEncoder> {
	const { format, sampleRate, channelCount, frameCount, bitrateKbps } = request;
	validateLegacyAudioExportProfile(format, sampleRate, channelCount, bitrateKbps);
	if (!Number.isSafeInteger(frameCount) || frameCount < 1 || frameCount > sampleRate * LARGE_AUDIO_DURATION_SECONDS) {
		throw new RangeError('The built-in audio encoder accepts up to one hour of PCM.');
	}
	const runtime = await openRuntime(await compileLegacyAudioPayload(loadPayload));
	if (runtime.call('encode_open', legacyAudioExportFormatId(format), sampleRate, channelCount, Math.round(bitrateKbps * 1000)) !== 1) {
		throw new Error('The built-in audio encoder refused the export settings.');
	}
	const inputPointer = runtime.call('input_samples');
	const outputPointer = runtime.call('output');
	let closed = false;
	let finished = false;
	let written = 0;
	let outputBytes = 0;
	return Object.freeze({
		write(input: Uint8Array, frames: number): Uint8Array<ArrayBuffer> {
			assertOpen();
			if (!Number.isSafeInteger(frames) || frames < 1 || frames > LARGE_AUDIO_PCM_CHUNK_FRAMES
				|| frames > frameCount - written || input.byteLength !== frames * channelCount * 4) {
				throw new RangeError('The audio encoder PCM block has invalid geometry.');
			}
			const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
			for (let offset = 0; offset < input.byteLength; offset += 4) {
				if (!Number.isFinite(view.getFloat32(offset, true))) throw new RangeError('The export includes non-finite PCM.');
			}
			new Uint8Array(runtime.memory.buffer, inputPointer, input.byteLength).set(input);
			const bytes = take(runtime.call('encode_write', frames));
			written += frames;
			return bytes;
		},
		finish() {
			assertOpen();
			if (written !== frameCount) throw new Error('The audio export did not receive all of its PCM.');
			const bytes = take(runtime.call('encode_finish'));
			finished = true;
			if (!outputBytes) throw new Error('The audio encoder produced an empty file.');
			return bytes;
		},
		close() {
			if (closed) return;
			closed = true;
			runtime.call('encode_close');
		},
	});
	function take(length: number): Uint8Array<ArrayBuffer> {
		if (length < 0 || length > PACKET_BYTES) throw new Error('The audio encoder failed to produce a bounded packet.');
		outputBytes += length;
		return new Uint8Array(runtime.memory.buffer, outputPointer, length).slice();
	}
	function assertOpen(): void {
		if (closed || finished) throw new Error('The audio encoder is closed.');
	}
}

async function compileLegacyAudioPayload(loadPayload: LoadPayload): Promise<WebAssembly.Module> {
	const bytes = Uint8Array.from(await loadPayload());
	if (bytes.byteLength !== LEGACY_AUDIO_PAYLOAD_BYTES
		|| Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
			byte => byte.toString(16).padStart(2, '0')).join('') !== LEGACY_AUDIO_PAYLOAD_SHA256) {
		throw new Error('The built-in audio payload failed authentication.');
	}
	return WebAssembly.compile(bytes);
}

async function openRuntime(module: WebAssembly.Module, readInput?: ReadInput) {
	let readFailure: { readonly error: unknown } | null = null;
	const read = (offset: number, pointer: number, length: number): number => {
		try {
			if (!readInput || readFailure || offset < 0 || length < 1 || length > PACKET_BYTES
				|| pointer <= 0 || pointer + length > memory.buffer.byteLength) return -1;
			const input = readInput(offset, length);
			if (input.byteLength !== length) return -1;
			new Uint8Array(memory.buffer, pointer, length).set(input);
			return length;
		} catch (error) { readFailure = { error }; return -1; }
	};
	const denied = () => 8; // WASI EBADF, all file descriptors are closed.
	const trap = () => { throw new Error('The built-in audio codec aborted.'); };
	const imports: WebAssembly.Imports = {
		env: { scala_input: read, emscripten_notify_memory_growth() {}, _tzset_js: trap },
		wasi_snapshot_preview1: { fd_close: denied, fd_seek: denied, fd_write: denied, fd_read: denied,
			fd_fdstat_get: denied, clock_time_get: denied, proc_exit: trap, environ_sizes_get: denied, environ_get: denied },
	};
	for (const { module: namespace, name, kind } of WebAssembly.Module.imports(module)) {
		if (kind !== 'function' || !Object.hasOwn(imports[namespace] ?? {}, name)) {
			throw new Error('The built-in audio payload requests an unsupported host import.');
		}
	}
	const { exports } = await WebAssembly.instantiate(module, imports);
	const payloadMemory = exports.memory;
	if (!(payloadMemory instanceof WebAssembly.Memory) || payloadMemory.buffer.byteLength !== INITIAL_MEMORY) {
		throw new Error('The built-in audio payload reports invalid memory.');
	}
	const memory: WebAssembly.Memory = payloadMemory;
	const initialize = exports._initialize;
	if (typeof initialize !== 'function') throw new Error('The built-in audio payload has no initializer.');
	initialize();
	return {
		memory,
		call(name: string, ...args: number[]): number {
			const operation = exports[`scala_${name}`];
			if (typeof operation !== 'function') throw new Error(`The built-in audio payload is missing ${name}.`);
			let value: number;
			try { value = (operation as (...values: number[]) => number)(...args); }
			catch (error) {
				const failure = takeReadFailure();
				throw failure ? failure.error : error;
			}
			const failure = takeReadFailure();
			if (failure) throw failure.error;
			return value;
		},
	};

	function takeReadFailure(): { readonly error: unknown } | null {
		const result = readFailure;
		readFailure = null;
		return result;
	}
}
