/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { WMA_PAYLOAD_BYTES, WMA_PAYLOAD_SHA256 } from '../src/common/editor/wma/wma-payload-evidence.ts';
import { validateDesktopBundledCodecSourceCheckout } from './lib/desktop-bundled-codec-corresponding-source.mjs';

const root = new URL('../', import.meta.url);
const source = await validateDesktopBundledCodecSourceCheckout({ repositoryRoot: import.meta.dirname + '/..' });
const admitted = source.codecs.find(({ id }) => id === 'wma').wasm;
const bytes = await readFile(new URL(admitted.path, root));
assert.equal(bytes.byteLength, WMA_PAYLOAD_BYTES);
assert.equal(createHash('sha256').update(bytes).digest('hex'), WMA_PAYLOAD_SHA256);
const payload = await WebAssembly.compile(bytes);
const imports = WebAssembly.Module.imports(payload).map(entry => `${entry.kind}:${entry.module}.${entry.name}`).sort();
assert.deepEqual(imports, [
	'function:env._tzset_js', 'function:env.emscripten_notify_memory_growth', 'function:env.scw_read',
	...['clock_time_get', 'environ_get', 'environ_sizes_get', 'fd_close', 'fd_fdstat_get', 'fd_read', 'fd_seek', 'fd_write']
		.map(name => `function:wasi_snapshot_preview1.${name}`),
]);
const manifest = JSON.parse(await readFile(new URL('src/common/editor/wma/source-manifest.json', root), 'utf8'));
const exports = new Set(WebAssembly.Module.exports(payload).map(({ name }) => name));
for (const name of manifest.wasm.requiredExports) assert.ok(exports.has(name), `Missing WMA export ${name}.`);
process.stdout.write(`Verified ${bytes.byteLength} exact WMA WASM bytes and corresponding-source inputs.\n`);
