/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { LEGACY_AUDIO_PAYLOAD_BYTES, LEGACY_AUDIO_PAYLOAD_SHA256 } from '../src/common/editor/legacy-audio/legacy-audio-payload-evidence.ts';
import { LEGACY_AUDIO_SOURCE_PATH, readLegacyAudioPayload, readLegacyAudioSource } from './lib/legacy-audio-source.mjs';

const root = resolve(import.meta.dirname, '..');
const { manifest } = await readLegacyAudioSource(root);
assert.equal(manifest.wasm.byteLength, LEGACY_AUDIO_PAYLOAD_BYTES);
assert.equal(manifest.wasm.sha256, LEGACY_AUDIO_PAYLOAD_SHA256);
assert.ok(manifest.wasm.byteLength <= 3 * 1024 * 1024);
const bytes = await readLegacyAudioPayload(join(root, LEGACY_AUDIO_SOURCE_PATH, manifest.wasm.path), manifest);
const payload = await WebAssembly.compile(bytes);
const imports = WebAssembly.Module.imports(payload).map(entry => `${entry.kind}:${entry.module}.${entry.name}`).sort();
assert.deepEqual(imports, [
	'function:env._tzset_js', 'function:env.emscripten_notify_memory_growth', 'function:env.scala_input',
	...['clock_time_get', 'environ_get', 'environ_sizes_get', 'fd_close', 'fd_fdstat_get', 'fd_read', 'fd_seek', 'fd_write']
		.map(name => `function:wasi_snapshot_preview1.${name}`),
]);
const exports = WebAssembly.Module.exports(payload).map(({ name }) => name).sort();
assert.deepEqual(exports, [...manifest.wasm.exports, '__indirect_function_table',
	'_emscripten_stack_restore', 'emscripten_stack_get_current'].sort());
process.stdout.write(`Verified ${bytes.byteLength} exact built-in audio WASM bytes and corresponding-source inputs.\n`);
