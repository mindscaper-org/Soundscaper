/* SPDX-License-Identifier: AGPL-3.0-only */

import { ltcWasmBase64 } from './native/ltc-wasm.mjs';

interface LibltcExports {
	readonly memory: WebAssembly.Memory;
	_initialize(): void;
	malloc(length: number): number;
	free(pointer: number): void;
	scltc_pack(label: number, standard: number, dropFrame: number): bigint;
	scltc_read(decoder: number, reading: number): number;
	ltc_decoder_create(samplesPerFrame: number, queueLength: number): number;
	ltc_decoder_free(decoder: number): void;
	ltc_decoder_write_float(decoder: number, samples: number, frames: number, position: bigint): void;
}

let compiled: WebAssembly.Module | undefined;

export function loadLtcModule(): WebAssembly.Module {
	return compiled ??= new WebAssembly.Module(Uint8Array.from(atob(ltcWasmBase64), character => character.charCodeAt(0)));
}

export function instantiateLtc(module: WebAssembly.Module = loadLtcModule()): LibltcExports {
	const api = new WebAssembly.Instance(module, {
		env: { emscripten_notify_memory_growth() {} },
	}).exports as unknown as LibltcExports;
	api._initialize();
	return api;
}
