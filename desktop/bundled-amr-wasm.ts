/* SPDX-License-Identifier: AGPL-3.0-only */
import type { DedicatedAudioEncodeSession } from '../src/common/editor/dedicated-audio-encode-session.ts';
import { LARGE_AUDIO_PCM_CHUNK_FRAMES } from '../src/common/editor/large-audio-policy.ts';
import { amrProfile, type AmrFormat } from '../src/common/editor/amr/amr-profile.ts';
import { amrStorageFrameBytes, amrStorageHeader } from '../src/common/editor/amr/amr-storage.ts';
import { instantiateDirectBundledAudioCodecWasm } from './direct-bundled-audio-codec-wasm.ts';

export const AMR_WASM_BYTES = 368_992;
export const AMR_WASM_SHA256 = 'fddd1182ebd5c6eb21fc453d6bca44f189dec9979c340d0b92c8e1a4f76b2a78';
const PCM_SAMPLES = 320;
const PACKET_BYTES = 64;
const imports = Object.freeze({
	'wasi_snapshot_preview1.fd_close': () => 8,
	'wasi_snapshot_preview1.fd_seek': () => 8,
	'wasi_snapshot_preview1.fd_write': () => 8,
});

export async function openBundledAmrWasm(payload: Uint8Array) {
	const exports = await instantiateDirectBundledAudioCodecWasm(payload, imports,
		key => new Error(`The AMR payload imports unsupported authority ${key}.`), { expectedImportCount: Object.keys(imports).length });
	const memory = exports.memory;
	if (!(memory instanceof WebAssembly.Memory) || memory.buffer.byteLength !== 1_048_576) {
		throw new Error('The AMR payload has invalid memory.');
	}
	const call = (name: string): ((...args: number[]) => number) => {
		const fn = exports[name];
		if (typeof fn !== 'function') throw new Error(`Missing AMR payload export ${name}.`);
		return fn as (...args: number[]) => number;
	};
	call('_initialize')();
	const pcm = new Int16Array(memory.buffer, call('scamr_pcm')(), PCM_SAMPLES);
	const packet = new Uint8Array(memory.buffer, call('scamr_packet')(), PACKET_BYTES);
	const open = call('scamr_open');
	const encode = call('scamr_encode');
	const decode = call('scamr_decode');
	const close = call('scamr_close');

	return Object.freeze({
		open(format: AmrFormat, encodeMode: boolean) {
			if (open(Number(format === 'amr-wb'), Number(encodeMode)) !== 1) throw new Error('AMR initialization failed.');
		},
		encode(format: AmrFormat, mode: number, input: DataView, samples: number) {
			for (let index = 0; index < samples; index += 1) {
				const sample = input.getFloat32(index * 4, true);
				if (!Number.isFinite(sample)) throw new RangeError('AMR PCM contains a non-finite value.');
				pcm[index] = Math.max(-32_768, Math.min(32_767, Math.round(sample * 32_768)));
			}
			const length = encode(mode);
			if (length !== amrStorageFrameBytes(format, mode) || packet[0] !== (mode << 3 | 4)) {
				throw new Error('The AMR encoder returned an invalid speech frame.');
			}
			return packet.subarray(0, length);
		},
		decode(input: Uint8Array, output: Float32Array, expectedSamples: number) {
			packet.set(input);
			if (decode(input.byteLength) !== expectedSamples) throw new Error('The AMR decoder rejected a frame.');
			for (let index = 0; index < expectedSamples; index += 1) output[index] = pcm[index]! / 32_768;
		},
		close() { close(); },
	});
}

export function createAmrEncodeSession(codec: Awaited<ReturnType<typeof openBundledAmrWasm>>, format: AmrFormat,
	bitrateKbps: number, frameCount: number, sampleRate = amrProfile(format).sampleRates[0]): DedicatedAudioEncodeSession {
	const profile = amrProfile(format);
	const mode = profile.bitrates.indexOf(bitrateKbps);
	const samples = profile.sampleRates[0] / 50;
	if (mode < 0 || sampleRate !== profile.sampleRates[0] || !Number.isSafeInteger(frameCount) || frameCount < 1) {
		throw new RangeError('Invalid AMR stream geometry.');
	}
	const packetLength = amrStorageFrameBytes(format, mode);
	const pcm = new Uint8Array(samples * 4);
	const view = new DataView(pcm.buffer);
	let buffered = 0;
	let remaining = frameCount;
	let pendingHeader = amrStorageHeader(format);
	let finished = false;
	let closed = false;
	codec.open(format, true);

	return Object.freeze({
		write(input: Uint8Array, frames: number) {
			if (closed || finished || !Number.isSafeInteger(frames) || frames < 1 || frames > remaining
				|| frames > LARGE_AUDIO_PCM_CHUNK_FRAMES || input.length !== frames * 4) {
				throw new RangeError('Invalid AMR PCM packet.');
			}
			const output = new Uint8Array(pendingHeader.length + Math.floor((buffered + input.length) / pcm.length) * packetLength);
			output.set(pendingHeader);
			let written = pendingHeader.length;
			pendingHeader = new Uint8Array();
			for (let offset = 0; offset < input.length;) {
				const length = Math.min(input.length - offset, pcm.length - buffered);
				pcm.set(input.subarray(offset, offset + length), buffered);
				buffered += length;
				offset += length;
				if (buffered === pcm.length) {
					output.set(codec.encode(format, mode, view, samples), written);
					buffered = 0;
					written += packetLength;
				}
			}
			remaining -= frames;
			return output;
		},
		finish() {
			if (closed || finished || remaining) throw new RangeError('The AMR PCM stream is incomplete.');
			finished = true;
			pcm.fill(0, buffered);
			const bytes = buffered ? codec.encode(format, mode, view, samples).slice() : new Uint8Array();
			return { bytes, prefixPatch: new Uint8Array() };
		},
		close() {
			if (closed) return;
			closed = true;
			codec.close();
		},
	});
}
