/* SPDX-License-Identifier: AGPL-3.0-only */

import type { DedicatedAudioEncodeSession } from '../dedicated-audio-encode-session.ts';
import { LARGE_AUDIO_DURATION_SECONDS, LARGE_AUDIO_PCM_CHUNK_FRAMES } from '../large-audio-policy.ts';
import { APE_ENCODER_BYTES, APE_ENCODER_SHA256 } from './ape-payload-evidence.ts';
import { APE_MAXIMUM_OUTPUT_PACKET_BYTES, validateApeExportGeometry } from './ape-export-profile.ts';

const MAXIMUM_PREFIX_BYTES = 64 * 1024;

type ApeExports = Readonly<{
	memory: WebAssembly.Memory;
	_initialize(): void;
	scape_ape_open(frames: number, rate: number, channels: number): number;
	scape_ape_input(): number;
	scape_ape_output(): number;
	scape_ape_prefix(): number;
	scape_ape_write(frames: number): number;
	scape_ape_take(): number;
	scape_ape_finish(): number;
	scape_ape_close(): void;
}>;

export async function openApeEncodeSession(
	request: Readonly<{ frameCount: number; channelCount: number; sampleRate: number }>,
	loadPayload: () => Promise<Uint8Array> = fetchPayload,
): Promise<DedicatedAudioEncodeSession> {
	const { frameCount, channelCount, sampleRate } = request;
	validateApeExportGeometry(sampleRate, channelCount);
	if (!Number.isSafeInteger(frameCount) || frameCount < 1 || frameCount > sampleRate * LARGE_AUDIO_DURATION_SECONDS) {
		throw new RangeError('Monkey’s Audio export accepts up to one hour of PCM.');
	}
	const payload = Uint8Array.from(await loadPayload());
	if (payload.length !== APE_ENCODER_BYTES || (await sha256(payload)) !== APE_ENCODER_SHA256) {
		throw new Error('The Monkey’s Audio encoder failed authentication.');
	}
	const { instance } = await WebAssembly.instantiate(payload, {
		env: { emscripten_notify_memory_growth() {} },
	});
	const codec = instance.exports as unknown as ApeExports;
	codec._initialize();
	if (codec.scape_ape_open(frameCount, sampleRate, channelCount) !== 1) throw new Error('The Monkey’s Audio encoder could not open.');
	let written = 0, closed = false, finished = false;
	return Object.freeze({
		write(input: Uint8Array, frames: number): Uint8Array<ArrayBuffer> {
			assertWritable();
			if (!(input instanceof Uint8Array) || !Number.isSafeInteger(frames) || frames < 1
				|| frames > LARGE_AUDIO_PCM_CHUNK_FRAMES || frames > frameCount - written
				|| input.length !== frames * channelCount * Float32Array.BYTES_PER_ELEMENT) {
				throw new RangeError('The Monkey’s Audio encoder received invalid PCM geometry.');
			}
			const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
			for (let offset = 0; offset < input.byteLength; offset += 4) {
				if (!Number.isFinite(view.getFloat32(offset, true))) throw new RangeError('The Monkey’s Audio encoder received non-finite PCM.');
			}
			new Uint8Array(codec.memory.buffer, codec.scape_ape_input(), input.length).set(input);
			if (codec.scape_ape_write(frames) !== 1) {
				close();
				throw new Error('The Monkey’s Audio encoder could not write PCM.');
			}
			written += frames;
			return take();
		},
		finish() {
			assertWritable();
			if (written !== frameCount) throw new Error('The Monkey’s Audio encoder did not receive all of its PCM.');
			const prefixBytes = codec.scape_ape_finish();
			if (prefixBytes < 76 || prefixBytes > MAXIMUM_PREFIX_BYTES) {
				close();
				throw new Error('The Monkey’s Audio encoder could not finalize its seek table.');
			}
			finished = true;
			return { bytes: take(), prefixPatch: new Uint8Array(codec.memory.buffer, codec.scape_ape_prefix(), prefixBytes).slice() };
		},
		close,
	});
	function close(): void {
		if (closed) return;
		closed = true;
		codec.scape_ape_close();
	}
	function assertWritable(): void {
		if (closed || finished) throw new Error('The Monkey’s Audio encoder is finished or closed.');
	}
	function take(): Uint8Array<ArrayBuffer> {
		const bytes = codec.scape_ape_take();
		if (bytes < 0 || bytes > APE_MAXIMUM_OUTPUT_PACKET_BYTES) throw new RangeError('Invalid Monkey’s Audio output size.');
		return new Uint8Array(codec.memory.buffer, codec.scape_ape_output(), bytes).slice();
	}
}

async function fetchPayload(): Promise<Uint8Array<ArrayBuffer>> {
	const response = await fetch(new URL('./ape-encoder.wasm', import.meta.url));
	if (!response.ok) throw new Error('The Monkey’s Audio encoder could not be loaded.');
	return new Uint8Array(await response.arrayBuffer());
}

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
	return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}
