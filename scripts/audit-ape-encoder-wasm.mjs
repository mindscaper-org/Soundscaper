/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { APE_ENCODER_BYTES, APE_ENCODER_SHA256 } from '../src/common/editor/ape/ape-payload-evidence.ts';
import { APE_SOURCE_PATH, APE_WASM_NAME, readApeCodecSource, readApePayload } from './lib/ape-codec-source.mjs';

const root = resolve(import.meta.dirname, '..');
const { manifest, files } = await readApeCodecSource(root);
assert.equal(manifest.wasm.byteLength, APE_ENCODER_BYTES);
assert.equal(manifest.wasm.sha256, APE_ENCODER_SHA256);
assert.ok(APE_ENCODER_BYTES <= 64 * 1024);
assert.ok(manifest.notices.every(path => files.some(file => file.path === path)));
const wasm = await WebAssembly.compile(await readApePayload(join(root, APE_SOURCE_PATH, APE_WASM_NAME), manifest));
assert.deepEqual(WebAssembly.Module.imports(wasm), [{ module: 'env', name: 'emscripten_notify_memory_growth', kind: 'function' }]);
assert.deepEqual(WebAssembly.Module.exports(wasm).map(({ name }) => name).sort(), [...manifest.wasm.exports].sort());
process.stdout.write(`Verified ${APE_ENCODER_BYTES} APE encoder WASM bytes and source pins.\n`);
