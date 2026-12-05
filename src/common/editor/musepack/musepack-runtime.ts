/* SPDX-License-Identifier: AGPL-3.0-only */

import { hex } from '../../media/bytes.ts';
import { LARGE_AUDIO_DURATION_SECONDS, LARGE_AUDIO_FILE_BYTES, LARGE_AUDIO_PCM_CHUNK_FRAMES } from '../large-audio-policy.ts';
import { assertMusepackGeometry } from './musepack-profile.ts';
import { MUSEPACK_WASM_BYTES, MUSEPACK_WASM_SHA256 } from './musepack-wasm-evidence.ts';
import type { DedicatedAudioEncodeSession } from '../dedicated-audio-encode-session.ts';

type ReadInput = (offset: number, length: number) => Uint8Array;
type LoadPayload = () => Promise<Uint8Array>;
interface MusepackExports {
	readonly memory: WebAssembly.Memory;
	_initialize(): void;
	mpc_decode_open(size: number): number;
	mpc_decode_rate(): number;
	mpc_decode_channels(): number;
	mpc_decode_frames(): number;
	mpc_decode_read(): number;
	mpc_decode_output(): number;
	mpc_decode_close(): void;
	mpc_encode_open(rate: number, channels: number, frames: number): number;
	mpc_encode_input(): number;
	mpc_encode_output(): number;
	mpc_encode_write(frames: number): number;
	mpc_encode_finish(): number;
	mpc_encode_close(): void;
}

export async function fetchMusepackPayload(): Promise<Uint8Array<ArrayBuffer>> {
	const response = await fetch(new URL('./musepack.wasm', import.meta.url));
	if (!response.ok) throw new Error('The Musepack codec could not be loaded.');
	return new Uint8Array(await response.arrayBuffer());
}

export async function createMusepackDecoder(size: number, readInput: ReadInput, load: LoadPayload = fetchMusepackPayload) {
	if (!Number.isSafeInteger(size) || size < 4 || size > LARGE_AUDIO_FILE_BYTES) {
		throw new RangeError('The Musepack file exceeds its supported size.');
	}
	let failed = false;
	const runtime = await openRuntime(load, (offset, pointer, length) => {
		try {
			if (failed || offset < 0 || length < 1 || length > 65_536 || length > size - offset
				|| pointer <= 0 || pointer + length > runtime.memory.buffer.byteLength) return -1;
			const bytes = readInput(offset, length);
			if (bytes.byteLength !== length) return -1;
			new Uint8Array(runtime.memory.buffer, pointer, length).set(bytes);
			return length;
		} catch { failed = true; return -1; }
	});
	try {
		if (runtime.mpc_decode_open(size) !== 1) throw invalidDecode();
		const sampleRate = runtime.mpc_decode_rate();
		const channelCount = runtime.mpc_decode_channels();
		const frameCount = runtime.mpc_decode_frames();
		assertMusepackGeometry(sampleRate, channelCount);
		assertFrameCount(frameCount, sampleRate);
		const pointer = runtime.mpc_decode_output();
		let closed = false, decoded = 0;
		return {
			sampleRate, channelCount, frameCount,
			read(): Float32Array<ArrayBuffer> | null {
				if (closed) throw new Error('The Musepack decoder is closed.');
				const frames = runtime.mpc_decode_read();
				if (frames < 0 || frames > LARGE_AUDIO_PCM_CHUNK_FRAMES || frames > frameCount - decoded
					|| frames === 0 && decoded !== frameCount) throw invalidDecode();
				if (!frames) return null;
				decoded += frames;
				const pcm = new Float32Array(runtime.memory.buffer, pointer, frames * channelCount).slice();
				if (!pcm.every(Number.isFinite)) throw invalidDecode();
				return pcm;
			},
			close() {
				if (closed) return;
				closed = true;
				runtime.mpc_decode_close();
			},
		};
	} catch (error) {
		runtime.mpc_decode_close();
		throw error;
	}
}

export async function openMusepackEncoder(request: Readonly<{ sampleRate: number; channelCount: number; frameCount: number }>,
	load: LoadPayload = fetchMusepackPayload,
): Promise<DedicatedAudioEncodeSession> {
	const { sampleRate, channelCount, frameCount } = request;
	assertMusepackGeometry(sampleRate, channelCount);
	assertFrameCount(frameCount, sampleRate);
	const runtime = await openRuntime(load);
	const input = runtime.mpc_encode_input();
	const output = runtime.mpc_encode_output();
	let written = 0, closed = false, finished = false;
	let header: Uint8Array<ArrayBuffer>;
	try { header = take(runtime.mpc_encode_open(sampleRate, channelCount, frameCount)); }
	catch (error) { close(); throw error; }
	return {
		write(bytes, frames) {
			assertOpen();
			if (!Number.isSafeInteger(frames) || frames < 1 || frames > LARGE_AUDIO_PCM_CHUNK_FRAMES
				|| frames > frameCount - written || bytes.byteLength !== frames * channelCount * 4) {
				throw new RangeError('Musepack PCM packet geometry is invalid.');
			}
			const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
			const pcm = new Float32Array(runtime.memory.buffer, input, frames * channelCount);
			for (let i = 0; i < pcm.length; i++) {
				const sample = view.getFloat32(i * 4, true);
				if (!Number.isFinite(sample)) throw new RangeError('Musepack requires finite PCM samples.');
				pcm[i] = sample;
			}
			const packet = take(runtime.mpc_encode_write(frames));
			written += frames;
			if (!header.length) return packet;
			const first = new Uint8Array(header.length + packet.length);
			first.set(header);
			first.set(packet, header.length);
			header = new Uint8Array();
			return first;
		},
		finish() {
			assertOpen();
			if (written !== frameCount) throw new Error('Musepack export ended before all PCM was written.');
			const bytes = take(runtime.mpc_encode_finish());
			finished = true;
			return { bytes, prefixPatch: new Uint8Array() };
		},
		close,
	};

	function close(): void {
		if (closed) return;
		closed = true;
		runtime.mpc_encode_close();
	}
	function assertOpen(): void {
		if (closed || finished) throw new Error('The Musepack encoder is closed.');
	}
	function take(length: number): Uint8Array<ArrayBuffer> {
		if (length < 0 || length > 256 * 1024) throw new Error('The Musepack encoder failed to produce a bounded packet.');
		return new Uint8Array(runtime.memory.buffer, output, length).slice();
	}
}

function assertFrameCount(frames: number, rate: number): void {
	if (!Number.isSafeInteger(frames) || frames < 1 || frames > rate * LARGE_AUDIO_DURATION_SECONDS) {
		throw new RangeError('Musepack supports up to one hour of audio.');
	}
}

function invalidDecode(): Error { return new Error('The Musepack file is invalid or truncated.'); }

async function openRuntime(load: LoadPayload,
	read: (offset: number, pointer: number, length: number) => number = () => -1,
): Promise<MusepackExports> {
	const bytes = Uint8Array.from(await load());
	if (bytes.byteLength !== MUSEPACK_WASM_BYTES || hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))) !== MUSEPACK_WASM_SHA256) {
		throw new Error('The Musepack payload failed authentication.');
	}
	const denied = () => 8; // WASI EBADF, all file descriptors are closed.
	const trap = () => { throw new Error('The Musepack codec aborted.'); };
	const { instance } = await WebAssembly.instantiate(bytes, {
		env: { scape_musepack_read: read },
		wasi_snapshot_preview1: { fd_close: denied, fd_seek: denied, fd_write: denied, fd_read: denied, proc_exit: trap,
			clock_time_get: denied, environ_sizes_get: denied, environ_get: denied },
	});
	const runtime = instance.exports as unknown as MusepackExports;
	runtime._initialize();
	return runtime;
}
