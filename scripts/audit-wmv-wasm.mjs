/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { WMV_PAYLOAD_BYTES, WMV_PAYLOAD_SHA256 } from '../src/common/editor/wmv/wmv-payload-evidence.ts';
import { readWmvPayload, readWmvSourceManifest } from './lib/wmv-source.mjs';

const root = resolve(import.meta.dirname, '..');
const { manifest } = await readWmvSourceManifest(root);
const bytes = await readWmvPayload(root, manifest);
assert.equal(bytes.byteLength, WMV_PAYLOAD_BYTES);
assert.equal(manifest.wasm.sha256, WMV_PAYLOAD_SHA256);
assert.deepEqual(manifest.configureArguments.filter(argument => argument.startsWith('--enable-')),
	['--enable-cross-compile', '--enable-encoder=wmv1,wmv2,wmav2', '--enable-muxer=asf']);
const module = await WebAssembly.compile(bytes);
assert.deepEqual(WebAssembly.Module.imports(module).map(({ kind, module: namespace, name }) => `${kind}:${namespace}.${name}`).sort(),
	manifest.wasm.imports);
assert.deepEqual(WebAssembly.Module.exports(module).map(({ name }) => name).sort(), [...manifest.wasm.exports].sort());
process.stdout.write(`Verified ${bytes.byteLength} exact WMV WASM bytes and corresponding-source inputs.\n`);
