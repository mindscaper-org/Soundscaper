/* SPDX-License-Identifier: AGPL-3.0-only */
import { AC3_ENCODER_DELAY, AC3_FRAME_SAMPLES, AC3_MAX_FRAME_BYTES, readAc3Syncframe } from '../src/common/editor/ac3/ac3-syncframes.ts';
import type { DedicatedAudioEncodeSession } from '../src/common/editor/dedicated-audio-encode-session.ts';
import { instantiateDirectBundledAudioCodecWasm } from './direct-bundled-audio-codec-wasm.ts';
import { assertFiniteFloat32Pcm } from './finite-float32-pcm.ts';

const MAX_PCM_BYTES = AC3_FRAME_SAMPLES * 6 * 4;
const imports = Object.freeze({
	'wasi_snapshot_preview1.fd_close': () => 8,
	'wasi_snapshot_preview1.fd_seek': () => 8,
	'wasi_snapshot_preview1.fd_write': () => 8,
	'wasi_snapshot_preview1.fd_read': () => 8,
	'wasi_snapshot_preview1.fd_fdstat_get': () => 8,
	'wasi_snapshot_preview1.environ_sizes_get': () => 52,
	'wasi_snapshot_preview1.environ_get': () => 52,
	'wasi_snapshot_preview1.clock_time_get': () => 52,
});
type Codec = Awaited<ReturnType<typeof openBundledAc3Wasm>>;
export interface Ac3EncodeGeometry {
	readonly sampleRate: number;
	readonly channelCount: number;
	readonly bitrateKbps: number;
	readonly frameCount: number;
}

export async function openBundledAc3Wasm(payload: Uint8Array) {
	const exports = await instantiateDirectBundledAudioCodecWasm(payload, imports,
		(key) => new Error(`The AC-3 payload imports unsupported authority ${key}.`), { expectedImportCount: Object.keys(imports).length });
	const memory = exports.memory;
	if (!(memory instanceof WebAssembly.Memory) || memory.buffer.byteLength !== 8 * 1024 * 1024) {
		throw new Error('The AC-3 payload has invalid memory.');
	}
	const call = (name: string): ((...args: number[]) => number) => {
		const fn = exports[name];
		if (typeof fn !== 'function') throw new Error(`Missing AC-3 payload export ${name}.`);
		return fn as (...args: number[]) => number;
	};
	call('_initialize')();
	const pcmOffset = call('scac_pcm')();
	const packetOffset = call('scac_packet')();
	if (call('scac_version')() !== 1 || pcmOffset < 1 || packetOffset < 1
		|| pcmOffset + MAX_PCM_BYTES > memory.buffer.byteLength || packetOffset + AC3_MAX_FRAME_BYTES > memory.buffer.byteLength) {
		throw new Error('The AC-3 payload has invalid buffer geometry.');
	}
	const open = call('scac_open');
	const encode = call('scac_encode');
	const decode = call('scac_decode');
	const close = call('scac_close');
	return Object.freeze({
		open(geometry?: Ac3EncodeGeometry) {
			if (open(geometry ? 1 : 0, geometry?.sampleRate ?? 0, geometry?.channelCount ?? 0, geometry?.bitrateKbps ?? 0) !== 0) {
				throw new Error('The AC-3 codec initialization failed.');
			}
		},
		encode(input: Uint8Array, geometry: Ac3EncodeGeometry): Uint8Array<ArrayBuffer> {
			new Uint8Array(memory.buffer, pcmOffset, input.byteLength).set(input);
			const length = encode();
			if (length < 7 || length > AC3_MAX_FRAME_BYTES) throw new Error('The AC-3 encoder returned an invalid packet length.');
			const output = new Uint8Array(memory.buffer, packetOffset, length).slice();
			const frame = readAc3Syncframe(output);
			if (!frame || frame.byteLength !== length || frame.sampleRate !== geometry.sampleRate
				|| frame.channelCount !== geometry.channelCount || frame.bitrateKbps !== geometry.bitrateKbps) {
				throw new Error('The AC-3 encoder returned a different packet configuration.');
			}
			return output;
		},
		decode(packet: Uint8Array, sampleRate: number, channels: number, destination: Uint8Array): void {
			new Uint8Array(memory.buffer, packetOffset, packet.byteLength).set(packet);
			if (decode(packet.byteLength, sampleRate, channels) !== AC3_FRAME_SAMPLES) {
				throw new Error('The AC-3 decoder rejected a syncframe.');
			}
			destination.set(new Uint8Array(memory.buffer, pcmOffset, AC3_FRAME_SAMPLES * channels * 4));
			assertFiniteFloat32Pcm(destination, () => new Error('The AC-3 decoder produced non-finite samples.'));
		},
		close() { close(); },
	});
}

export function createAc3EncodeSession(codec: Codec, geometry: Ac3EncodeGeometry): DedicatedAudioEncodeSession {
	const stride = geometry.channelCount * 4;
	const pcm = new Uint8Array(AC3_FRAME_SAMPLES * stride);
	let remaining = geometry.frameCount;
	let buffered = 0;
	let closed = false;
	let finished = false;
	codec.open(geometry);
	const write = (input: Uint8Array): Uint8Array<ArrayBuffer> => {
		const maxFrames = Math.floor((buffered + input.byteLength) / pcm.byteLength);
		const output = new Uint8Array(maxFrames * AC3_MAX_FRAME_BYTES);
		let written = 0;
		for (let offset = 0; offset < input.byteLength;) {
			const count = Math.min(input.byteLength - offset, pcm.byteLength - buffered);
			pcm.set(input.subarray(offset, offset + count), buffered);
			buffered += count;
			offset += count;
			if (buffered === pcm.byteLength) {
				const frame = codec.encode(pcm, geometry);
				output.set(frame, written);
				written += frame.byteLength;
				buffered = 0;
			}
		}
		return output.subarray(0, written);
	};
	return Object.freeze({
		write(input: Uint8Array, frames: number) {
			if (closed || finished || !Number.isSafeInteger(frames) || frames < 1 || frames > remaining
				|| input.byteLength !== frames * stride || frames > 16_384) throw new RangeError('Invalid AC-3 PCM packet.');
			assertFiniteFloat32Pcm(input, () => new RangeError('AC-3 PCM contains non-finite samples.'));
			remaining -= frames;
			return write(input);
		},
		finish() {
			if (closed || finished || remaining) throw new RangeError('The AC-3 PCM stream is incomplete.');
			finished = true;
			const needed = buffered + AC3_ENCODER_DELAY * stride;
			return { bytes: write(new Uint8Array(Math.ceil(needed / pcm.byteLength) * pcm.byteLength - buffered)), prefixPatch: new Uint8Array() };
		},
		close() {
			if (closed) return;
			closed = true;
			codec.close();
		},
	});
}
