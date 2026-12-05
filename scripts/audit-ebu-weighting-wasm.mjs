/* SPDX-License-Identifier: AGPL-3.0-only */

import { auditEmbeddedMediaWasm } from './lib/audit-embedded-media-wasm.mjs';
import { ebuR128WasmBase64 } from '../src/common/editor/ebu-r128/native/k-weighting-wasm.mjs';

await auditEmbeddedMediaWasm({
	native: 'src/common/editor/ebu-r128/native',
	archiveName: 'libebur128-1.2.6.tar.gz',
	outputName: 'ebu-r128.wasm',
	base64: ebuR128WasmBase64,
	imports: ['env.emscripten_notify_memory_growth'],
	exports: ['scebu_open', 'scebu_weight'],
});
