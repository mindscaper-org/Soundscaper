/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { MUSEPACK_WASM_BYTES, MUSEPACK_WASM_SHA256 } from '../src/common/editor/musepack/musepack-wasm-evidence.ts';
import { MUSEPACK_SOURCE_PATH, readMusepackSource, verifyMusepackBytes } from './lib/musepack-source.mjs';

const root = resolve(import.meta.dirname, '..');
const { manifest } = await readMusepackSource(root);
assert.equal(manifest.wasm.byteLength, MUSEPACK_WASM_BYTES);
assert.equal(manifest.wasm.sha256, MUSEPACK_WASM_SHA256);
assert.ok(MUSEPACK_WASM_BYTES <= 256 * 1024);
const bytes = await readFile(join(root, MUSEPACK_SOURCE_PATH, 'musepack.wasm'));
verifyMusepackBytes(bytes, manifest.wasm, 'Musepack WASM payload');
const module = await WebAssembly.compile(bytes);
assert.deepEqual(WebAssembly.Module.imports(module).map(({ kind, module, name }) => `${kind}:${module}.${name}`).sort(), [
	'function:env.scape_musepack_read',
	...['clock_time_get', 'environ_get', 'environ_sizes_get', 'fd_close', 'fd_read', 'fd_seek', 'fd_write', 'proc_exit']
		.map(name => `function:wasi_snapshot_preview1.${name}`),
]);
assert.deepEqual(WebAssembly.Module.exports(module).map(({ name }) => name).sort(), [
	'memory', '_initialize', '__indirect_function_table', '_emscripten_stack_restore', 'emscripten_stack_get_current',
	...['open', 'write', 'finish', 'close', 'input', 'output'].map(name => `mpc_encode_${name}`),
	...['open', 'rate', 'channels', 'frames', 'read', 'output', 'close'].map(name => `mpc_decode_${name}`),
].sort());
process.stdout.write(`Verified ${bytes.byteLength} exact Musepack WASM bytes and corresponding-source inputs.\n`);
