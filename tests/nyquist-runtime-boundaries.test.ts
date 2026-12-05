/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
	evaluateNyquist,
	loadNyquistWasm,
	NYQUIST_REQUIRED_EXPORTS,
	type NyquistWasmRuntime,
} from '../src/common/editor/nyquist/runtime.js';

const WASM_HEADER = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
const NYQUIST_ASSET = new URL('../src/common/editor/nyquist/nyquist.wasm', import.meta.url);
const numberRequest = { source: '42', sampleRate: 48_000, channels: [] };

test('Nyquist reports unavailable WASM with the original load or compilation cause', async (context) => {
	const networkError = new Error('test asset connection closed');
	context.mock.method(globalThis, 'fetch', async () => { throw networkError; });
	await assert.rejects(loadNyquistWasm(NYQUIST_ASSET), {
		code: 'NYQUIST_WASM_UNAVAILABLE',
		cause: networkError,
	});
	await assert.rejects(loadNyquistWasm(new Response(null, {
		status: 503,
		statusText: 'Service Unavailable',
	})), { code: 'NYQUIST_WASM_UNAVAILABLE', message: /503 Service Unavailable/u });
	await assert.rejects(loadNyquistWasm(new Response(Uint8Array.of(0x00, 0x61))), (error: unknown) => {
		assert.ok(error instanceof Error && 'code' in error);
		assert.equal(error.code, 'NYQUIST_WASM_UNAVAILABLE');
		assert.ok(error.cause instanceof WebAssembly.CompileError);
		return true;
	});
});

test('Nyquist validates real WASM imports, required exports, and ABI version before use', async () => {
	for (const [kind, name, message] of [
		['memory', 'memory', /forbidden memory import env\.memory/u],
		['function', 'unknownHostFunction', /unexpected import env\.unknownHostFunction/u],
	] as const) {
		const module = await WebAssembly.compile(importModule(kind, name));
		await assert.rejects(loadNyquistWasm(module), { code: 'NYQUIST_FORBIDDEN_IMPORT', message });
	}
	await assert.rejects(loadNyquistWasm(Uint8Array.from(WASM_HEADER).buffer), {
		code: 'NYQUIST_MISSING_EXPORT',
		message: /missing export _initialize/u,
	});
	await assert.rejects(loadNyquistWasm(abiModule(false)), {
		code: 'NYQUIST_MISSING_EXPORT',
		message: /missing its exported memory/u,
	});
	await assert.rejects(loadNyquistWasm(abiModule(true)), {
		code: 'NYQUIST_ABI_MISMATCH',
		message: /Unsupported Nyquist WASM ABI 2; expected 1/u,
	});
});

test('Nyquist frees the source and destroys the session after a trap or an invalid result discriminator', async () => {
	const module = await pinnedModule();
	const trap = new WebAssembly.RuntimeError('test evaluator trap');
	for (const [evaluate, expected] of [
		[() => { throw trap; }, { code: 'NYQUIST_WASM_TRAP', cause: trap }],
		[() => 100, { code: 'NYQUIST_INVALID_RESULT', message: /invalid result discriminator/u }],
	] as const) {
		const runtime = await loadNyquistWasm(module);
		const calls = trackDisposal(runtime);
		Object.assign(runtime.exports, { nyq_eval: evaluate });
		await assert.rejects(evaluateNyquist(numberRequest, runtime), expected);
		assertDisposal(calls, ['free', 'destroy']);
	}
});

test('Nyquist does not read null, unaligned, or out-of-range guest PCM pointers', async () => {
	const module = await pinnedModule();
	for (const [pointer, message] of [
		[0, /null input pointer/u],
		[1, /misaligned input pointer/u],
	] as const) {
		const runtime = await loadNyquistWasm(module);
		const calls = trackDisposal(runtime);
		Object.assign(runtime.exports, { nyq_input_pointer: () => pointer });
		await assert.rejects(evaluateNyquist({
			...numberRequest, channels: [Float32Array.of(0.25, -0.25)],
		}, runtime), { code: 'NYQUIST_INVALID_POINTER', message });
		assertDisposal(calls, ['destroy']);
	}
	for (const [pointer, message] of [
		[0, /null output pointer/u],
		[1, /misaligned output pointer/u],
		[0x7fff_ffff, /points outside Nyquist WASM memory/u],
	] as const) {
		const runtime = await loadNyquistWasm(module);
		const calls = trackDisposal(runtime);
		Object.assign(runtime.exports, { nyq_audio_pointer: () => pointer });
		await assert.rejects(evaluateNyquist({
			...numberRequest, source: '(osc 60 0.001)', maxOutputFrames: 100,
		}, runtime), { code: 'NYQUIST_INVALID_POINTER', message });
		assertDisposal(calls, ['free', 'destroy']);
	}
});

test('Nyquist cleans up only acquired resources when session or source allocation fails', async () => {
	const module = await pinnedModule();
	for (const [name, message, disposal] of [
		['nyq_create', /could not allocate an evaluation session/u, []],
		['nyq_alloc', /could not allocate source memory/u, ['destroy']],
	] as const) {
		const runtime = await loadNyquistWasm(module);
		const calls = trackDisposal(runtime);
		Object.assign(runtime.exports, { [name]: () => 0 });
		await assert.rejects(evaluateNyquist(numberRequest, runtime), {
			code: 'NYQUIST_ALLOCATION_FAILED',
			message,
		});
		assertDisposal(calls, disposal);
	}
});

test('Nyquist cancels an acquired source and can evaluate again in the same interpreter', async () => {
	const runtime = await loadNyquistWasm(await pinnedModule());
	const calls = trackDisposal(runtime);
	const progress: number[] = [];
	let polls = 0;
	await assert.rejects(evaluateNyquist(numberRequest, runtime, {
		isCancelled: () => ++polls === 2,
		onProgress: (value: number) => progress.push(value),
	}), { name: 'AbortError' });
	assertDisposal(calls, ['free', 'destroy']);
	assert.deepEqual(progress, [0]);
	assert.deepEqual(await evaluateNyquist(numberRequest, runtime), {
		type: 'number', numericType: 'integer', value: 42, output: '',
	});
	assertDisposal(calls, ['free', 'destroy', 'free', 'destroy']);
});

test('Nyquist displays diagnostic output for a non-media Lisp list', async () => {
	const runtime = await loadNyquistWasm(await pinnedModule());
	assert.deepEqual(await evaluateNyquist({ ...numberRequest, source: '(list 1 2)' }, runtime), {
		type: 'message',
		message: 'Nyquist returned no audio, labels, message, or number.',
		output: '',
	});
	assert.deepEqual(await evaluateNyquist({
		...numberRequest,
		source: '(progn (format t "Notes for the user") (list 1 2))',
	}, runtime), { type: 'message', message: 'Notes for the user', output: 'Notes for the user' });
});

async function pinnedModule(): Promise<WebAssembly.Module> {
	return WebAssembly.compile(await readFile(NYQUIST_ASSET));
}

type Disposal = ['free' | 'destroy', number];

function trackDisposal(runtime: NyquistWasmRuntime): Disposal[] {
	const { nyq_free: free, nyq_destroy: destroy } = runtime.instance.exports;
	assert.ok(typeof free === 'function' && typeof destroy === 'function');
	const calls: Disposal[] = [];
	Object.assign(runtime.exports, {
		nyq_free(pointer: number) { calls.push(['free', pointer]); free(pointer); },
		nyq_destroy(handle: number) { calls.push(['destroy', handle]); destroy(handle); },
	});
	return calls;
}

function assertDisposal(calls: readonly Disposal[], order: readonly string[]): void {
	assert.deepEqual(calls.map(([operation]) => operation), order);
	assert.ok(calls.every(([, address]) => Number.isInteger(address) && address > 0));
}

function importModule(kind: 'function' | 'memory', name: string): Uint8Array<ArrayBuffer> {
	const type = section(1, [1, 0x60, 0, 0]); // One () -> () function type.
	const descriptor = kind === 'function' ? [0, 0] : [2, 0, 1]; // Type index 0 or one memory page.
	const imports = section(2, [1, ...wasmName('env'), ...wasmName(name), ...descriptor]);
	return Uint8Array.from([...WASM_HEADER, ...(kind === 'function' ? type : []), ...imports]);
}

function abiModule(exportMemory: boolean): Uint8Array<ArrayBuffer> {
	// All required function exports can share the unused void stub except the ABI query.
	const types = section(1, [2, 0x60, 0, 0, 0x60, 0, 1, 0x7f]);
	const functions = section(3, [2, 0, 1]);
	const memory = section(5, [1, 0, 1]);
	const exports = NYQUIST_REQUIRED_EXPORTS.slice(1).map((name) => [
		...wasmName(name), 0, name === 'nyq_abi_version' ? 1 : 0,
	]);
	if (exportMemory) exports.push([...wasmName('memory'), 2, 0]);
	const exportSection = section(7, [exports.length, ...exports.flat()]);
	const code = section(10, [2, 2, 0, 0x0b, 4, 0, 0x41, 2, 0x0b]); // Return the unsupported ABI 2.
	return Uint8Array.from([...WASM_HEADER, ...types, ...functions, ...memory, ...exportSection, ...code]);
}

function wasmName(name: string): number[] {
	const bytes = new TextEncoder().encode(name);
	return [...unsignedLeb128(bytes.length), ...bytes];
}

function section(id: number, bytes: number[]): number[] {
	return [id, ...unsignedLeb128(bytes.length), ...bytes];
}

function unsignedLeb128(value: number): number[] {
	const bytes = [];
	while (value >= 128) {
		bytes.push((value & 0x7f) | 0x80);
		value >>>= 7;
	}
	return [...bytes, value];
}
