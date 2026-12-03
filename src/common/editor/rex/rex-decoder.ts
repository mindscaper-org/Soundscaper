/* SPDX-License-Identifier: AGPL-3.0-only */

import { bytesToHex } from '@noble/hashes/utils.js';
import { LARGE_AUDIO_PCM_CHUNK_FRAMES } from '../large-audio-policy.ts';
import { inspectRexContainer, invalidRex, MAX_REX_SLICES, type RexGeometry } from './rex-container.ts';
import { planRexLoop, type RexLoopPlan, type RexSlice } from './rex-loop.ts';
import type { RexLoopMetadata } from './rex-loop-metadata.ts';
import manifest from './source-manifest.json' with { type: 'json' };

interface RexExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	_initialize(): void;
	malloc(bytes: number): number;
	free(pointer: number): void;
	rex_open(pointer: number, bytes: number): number;
	rex_close(handle: number): void;
	rex_pcm(handle: number): number;
	rex_info(handle: number, output: number): void;
	rex_slice(handle: number, index: number, output: number): void;
}

export interface RexDecoder {
	readonly sampleRate: number;
	readonly channelCount: number;
	readonly frameCount: number;
	readonly loop: RexLoopMetadata;
	read(): Float32Array<ArrayBuffer> | null;
	close(): void;
}

const INFO_FIELDS = 9;
const SLICE_FIELDS = 4;

export async function openRexDecoder(input: Uint8Array, wasm: Uint8Array<ArrayBuffer>): Promise<RexDecoder> {
	const geometry = inspectRexContainer(input);
	const api = await instantiate(wasm);
	const handle = openNativeRex(api, input);
	try {
		const plan = readLoopPlan(api, handle, geometry);
		const pcm = i32(api, api.rex_pcm(handle), geometry.frameCount * geometry.channelCount);
		return createReader(api, handle, geometry, plan, pcm);
	} catch (error) { api.rex_close(handle); throw error; }
}

function openNativeRex(api: RexExports, input: Uint8Array): number {
	const pointer = api.malloc(input.length);
	if (!pointer) throw invalidRex('exceeds the decoder input memory budget');
	try {
		new Uint8Array(api.memory.buffer, pointer, input.length).set(input);
		const handle = api.rex_open(pointer, input.length);
		if (!handle) throw invalidRex('could not be decoded');
		return handle;
	} finally { api.free(pointer); }
}

function readLoopPlan(api: RexExports, handle: number, geometry: RexGeometry): RexLoopPlan {
	const pointer = api.malloc(INFO_FIELDS * 4);
	if (!pointer) throw invalidRex('exceeds the decoder metadata memory budget');
	try {
		api.rex_info(handle, pointer);
		const [channels, rate, bits, frames, start, end, tempo, ppq, count] = i32(api, pointer, INFO_FIELDS);
		if (channels !== geometry.channelCount || rate !== geometry.sampleRate || bits !== geometry.bitDepth || frames !== geometry.frameCount
			|| count === undefined || count < 0 || count > MAX_REX_SLICES + 1) throw invalidRex('returned inconsistent source information');
		const slices: RexSlice[] = [];
		for (let index = 0; index < count; index++) {
			api.rex_slice(handle, index, pointer);
			const [sourceStart, length, ppq, synthetic] = i32(api, pointer, SLICE_FIELDS);
			if (sourceStart! < 0 || sourceStart! >= frames || length! < 1 || ppq! < 0) throw invalidRex('returned invalid slice information');
			slices.push({ sourceStart: sourceStart!, length: length!, ppq: ppq!, synthetic: synthetic === 1 });
		}
		return planRexLoop(geometry, start!, end!, tempo!, ppq!, slices);
	} finally { api.free(pointer); }
}

function createReader(api: RexExports, handle: number, geometry: RexGeometry, plan: RexLoopPlan, pcm: Int32Array): RexDecoder {
	let frame = 0, index = 0, closed = false;
	const { channelCount, sampleRate } = geometry;
	const divisor = geometry.bitDepth === 24 ? 8_388_608 : 32_768;
	return {
		sampleRate, channelCount, frameCount: plan.frameCount, loop: plan.loop,
		read() {
			if (closed) throw new Error('The REX decoder is closed.');
			if (frame === plan.frameCount) return null;
			const end = Math.min(frame + LARGE_AUDIO_PCM_CHUNK_FRAMES, plan.frameCount);
			const output = new Float32Array((end - frame) * channelCount);
			for (; index < plan.spans.length; index++) {
				const span = plan.spans[index]!;
				if (span.start >= end) break;
				const from = Math.max(frame, span.start);
				const spanEnd = span.start + span.length;
				const until = Math.min(end, spanEnd);
				const source = (span.sourceStart + from - span.start) * channelCount;
				const target = (from - frame) * channelCount;
				const sampleCount = (until - from) * channelCount;
				for (let sample = 0; sample < sampleCount; sample++) output[target + sample] = pcm[source + sample]! / divisor;
				if (spanEnd > end) break;
			}
			frame = end;
			return output;
		},
		close() {
			if (closed) return;
			closed = true;
			api.rex_close(handle);
		},
	};
}

function i32(api: RexExports, pointer: number, count: number): Int32Array {
	if (!pointer || pointer % 4 !== 0 || pointer < 0 || pointer + count * 4 > api.memory.buffer.byteLength) {
		throw invalidRex('returned an invalid decoder memory range');
	}
	return new Int32Array(api.memory.buffer, pointer, count);
}

async function instantiate(wasm: Uint8Array<ArrayBuffer>): Promise<RexExports> {
	if (wasm.byteLength !== manifest.wasm.byteLength
		|| bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', wasm))) !== manifest.wasm.sha256) {
		throw new Error('The REX codec failed its integrity check.');
	}
	const denied = () => 8;
	const { instance } = await WebAssembly.instantiate(wasm, {
		env: { emscripten_notify_memory_growth() {} },
		wasi_snapshot_preview1: { fd_close: denied, fd_seek: denied, fd_write: denied },
	});
	const api = instance.exports as RexExports;
	api._initialize();
	return api;
}
