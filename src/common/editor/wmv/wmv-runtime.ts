/* SPDX-License-Identifier: AGPL-3.0-only */

import { WMV_PAYLOAD_BYTES, WMV_PAYLOAD_SHA256 } from './wmv-payload-evidence.ts';

const INITIAL_MEMORY_BYTES = 16 * 1024 * 1024;
const MAXIMUM_MEMORY_BYTES = 128 * 1024 * 1024;
export const LEGACY_VIDEO_MEMORY_BYTES = 256 * 1024 * 1024;

interface WmvRuntimeOptions {
	readonly writeIngest?: (memory: WebAssembly.Memory, pointer: number, offset: number, count: number) => number;
	readonly maximumMemory?: number;
}

export async function openWmvRuntime(load: () => Promise<Uint8Array>, options: WmvRuntimeOptions = {}) {
	const loaded = await load();
	if (loaded.byteLength !== WMV_PAYLOAD_BYTES) throw new Error('The bundled legacy video payload failed authentication.');
	const bytes = Uint8Array.from(loaded);
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
	if (Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') !== WMV_PAYLOAD_SHA256) {
		throw new Error('The bundled legacy video payload failed authentication.');
	}
	const module = await WebAssembly.compile(bytes);
	const denied = () => 8; // WASI EBADF. No host files, environment, or system clock are available.
	const trap = () => { throw new Error('The bundled legacy video payload aborted.'); };
	let ownedMemory: WebAssembly.Memory | null = null;
	const imports: WebAssembly.Imports = {
		env: {
			emscripten_notify_memory_growth() {}, _tzset_js: trap,
			scv_write_ingest: (pointer: number, offset: number, count: number) =>
				ownedMemory && options.writeIngest ? options.writeIngest(ownedMemory, pointer, offset, count) : -1,
		},
		wasi_snapshot_preview1: { fd_close: denied, fd_seek: denied, fd_write: denied, fd_read: denied,
			fd_fdstat_get: denied, clock_time_get: denied, proc_exit: trap, environ_sizes_get: denied, environ_get: denied },
	};
	for (const { module: namespace, name, kind } of WebAssembly.Module.imports(module)) {
		if (kind !== 'function' || !Object.hasOwn(imports[namespace] ?? {}, name)) {
			throw new Error(`The bundled legacy video payload requests an unsupported host import (${namespace}.${name}).`);
		}
	}
	const { exports } = await WebAssembly.instantiate(module, imports);
	const { memory, _initialize: initialize } = exports;
	if (!(memory instanceof WebAssembly.Memory) || memory.buffer.byteLength !== INITIAL_MEMORY_BYTES || typeof initialize !== 'function') {
		throw new Error('The bundled legacy video payload has an invalid runtime interface.');
	}
	ownedMemory = memory;
	initialize();
	function call(name: string, ...args: number[]): number {
		const operation = exports[`scv_${name}`];
		if (typeof operation !== 'function') throw new Error(`The bundled legacy video payload is missing ${name}.`);
		const result = (operation as (...values: number[]) => number)(...args);
		if (ownedMemory && ownedMemory.buffer.byteLength > (options.maximumMemory ?? MAXIMUM_MEMORY_BYTES)) {
			throw new Error('The bundled legacy video payload exceeded its memory bound.');
		}
		return result;
	}
	return {
		memory, call,
		allocate(length: number) {
			const pointer = call('allocate', length);
			if (pointer <= 0 || pointer + length > memory.buffer.byteLength) throw new Error('The bundled legacy video buffer allocation failed.');
			return pointer;
		},
	};
}
