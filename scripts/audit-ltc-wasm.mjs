/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { unzipSync } from 'fflate';
import { auditEmbeddedMediaWasm } from './lib/audit-embedded-media-wasm.mjs';
import { ltcWasmBase64 } from '../src/common/editor/ltc/native/ltc-wasm.mjs';
import manifest from '../src/common/editor/ltc/native/source-manifest.json' with { type: 'json' };

const native = 'src/common/editor/ltc/native';
await auditEmbeddedMediaWasm({
	native,
	archiveName: 'libltc-1.3.2.tar.gz',
	outputName: 'ltc.wasm',
	base64: ltcWasmBase64,
	imports: ['env.emscripten_notify_memory_growth'],
	exports: ['scltc_pack', 'scltc_read', 'ltc_decoder_create', 'ltc_decoder_free', 'ltc_decoder_write_float'],
});
const local = new URL('../LICENSES/libltc/', import.meta.url);
const archive = unzipSync(await readFile(new URL('libltc-1.3.2-source.zip', local)));
assert.equal(createHash('sha256').update(archive['libltc-1.3.2.tar.gz']).digest('hex'), manifest.archiveSha256);
for (const name of ['COPYING', 'GPL-3.0.txt', 'README.md']) {
	assert.deepEqual(archive[name], Uint8Array.from(await readFile(new URL(name, local))));
}
for (const name of ['build.sh', 'ltc-adapter.c']) {
	const path = `${native}/${name}`;
	assert.deepEqual(archive[path], Uint8Array.from(await readFile(new URL(`../${path}`, import.meta.url))));
}
