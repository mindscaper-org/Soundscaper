/* SPDX-License-Identifier: AGPL-3.0-only */

import { sampleRateWasmBase64 } from './native/resample-wasm.mjs';

export const SAMPLE_RATE_CONVERTER_BLOCK_FRAMES = 8_192;
const MAXIMUM_CHANNELS = 64;

interface LibsamplerateExports {
	readonly memory: WebAssembly.Memory;
	_initialize(): void;
	malloc(bytes: number): number;
	free(pointer: number): void;
	scsrc_open(channels: number, ratio: number): number;
	scsrc_process(state: number, input: number, frames: number, output: number, capacity: number, ratio: number, end: number): number;
	src_delete(state: number): number;
}

interface SampleRateConverter {
	push(channels: readonly Float32Array[]): readonly Float32Array[];
	finish(expectedFrames: number): readonly Float32Array[];
	close(): void;
}

let compiled: WebAssembly.Module | undefined;

/** Convert sequential PCM at a fixed ratio, keeping the owner's exact delivery extent. */
export function createSampleRateConverter(inputRate: number, outputRate: number, channels: number,
	blockFrames = SAMPLE_RATE_CONVERTER_BLOCK_FRAMES): SampleRateConverter {
	const ratio = outputRate / inputRate;
	if (!Number.isSafeInteger(inputRate) || !Number.isSafeInteger(outputRate) || inputRate <= 0 || outputRate <= 0
		|| !Number.isSafeInteger(channels) || channels < 1 || channels > MAXIMUM_CHANNELS || ratio < 1 / 256 || ratio > 256
		|| !Number.isInteger(blockFrames) || blockFrames < 1 || blockFrames > SAMPLE_RATE_CONVERTER_BLOCK_FRAMES) {
		throw new RangeError('The sample-rate conversion geometry is outside its bound.');
	}
	const outputCapacity = Math.ceil((blockFrames + 128) * ratio) + 128;
	const capacity = blockFrames * channels;
	const native = inputRate === outputRate ? null : open(channels, ratio, capacity, outputCapacity);
	let pendingFrames = 0;
	let written = 0;
	let closed = false;

	function push(source: readonly Float32Array[]): readonly Float32Array[] {
		if (closed) throw new Error('The sample-rate converter is closed.');
		const frames = source[0]?.length ?? 0;
		if (frames > blockFrames || source.length !== channels
			|| source.some(plane => !(plane instanceof Float32Array) || plane.length !== frames)) {
			throw new RangeError('The sample-rate conversion block has invalid channel geometry.');
		}
		if (!native) {
			written += frames;
			return source;
		}
		if (frames === 0) return empty(channels);
		const output = pendingFrames ? convert(pendingFrames, false) : empty(channels);
		const buffer = native.input();
		for (let frame = 0; frame < frames; frame++) {
			for (let channel = 0; channel < channels; channel++) buffer[frame * channels + channel] = source[channel]![frame]!;
		}
		pendingFrames = frames;
		written += output[0]!.length;
		return output;
	}

	function convert(frames: number, final: boolean): Float32Array[] {
		if (!native) return empty(channels);
		const generated = native.convert(frames, final);
		return Array.from({ length: channels }, (_, channel) => {
			const plane = new Float32Array(generated.length / channels);
			for (let frame = 0; frame < plane.length; frame++) plane[frame] = generated[frame * channels + channel]!;
			return plane;
		});
	}

	function finish(expectedFrames: number): readonly Float32Array[] {
		if (closed) throw new Error('The sample-rate converter is closed.');
		if (!Number.isSafeInteger(expectedFrames) || expectedFrames < written) {
			throw new RangeError('The sample-rate conversion extent is shorter than its published output.');
		}
		try {
			const tail = pendingFrames ? convert(pendingFrames, true) : empty(channels);
			const remaining = expectedFrames - written;
			return tail.map(plane => {
				if (plane.length === remaining) return plane;
				const exact = new Float32Array(remaining);
				exact.set(plane.subarray(0, remaining));
				return exact;
			});
		} finally {
			close();
		}
	}

	function close(): void {
		if (closed) return;
		closed = true;
		native?.close();
	}

	return { push, finish, close };
}

function empty(channels: number): Float32Array[] {
	return Array.from({ length: channels }, () => new Float32Array(0));
}

function open(channels: number, ratio: number, inputCapacity: number, outputCapacity: number) {
	compiled ??= new WebAssembly.Module(Uint8Array.from(atob(sampleRateWasmBase64), character => character.charCodeAt(0)));
	const api = new WebAssembly.Instance(compiled, {
		env: { emscripten_notify_memory_growth() {} },
		// The compiled libc has diagnostics stubs; the converter receives no file descriptors.
		wasi_snapshot_preview1: { fd_close: () => 8, fd_seek: () => 8, fd_write: () => 8 },
	}).exports as unknown as LibsamplerateExports;
	api._initialize();
	const state = api.scsrc_open(channels, ratio);
	if (!state) throw new Error('libsamplerate could not initialize the converter.');
	const input = api.malloc(inputCapacity * Float32Array.BYTES_PER_ELEMENT);
	const output = api.malloc(outputCapacity * channels * Float32Array.BYTES_PER_ELEMENT);
	if (!input || !output) {
		close();
		throw new RangeError('libsamplerate could not reserve bounded PCM buffers.');
	}

	function close(): void {
		api.free(output);
		api.free(input);
		api.src_delete(state);
	}

	return {
		input: () => new Float32Array(api.memory.buffer, input, inputCapacity),
		convert(frames: number, final: boolean) {
			const count = api.scsrc_process(state, input, frames, output, outputCapacity, ratio, Number(final));
			if (count < 0 || count > outputCapacity) throw new Error('libsamplerate could not consume the complete PCM block.');
			return new Float32Array(api.memory.buffer, output, count * channels);
		},
		close,
	};
}
