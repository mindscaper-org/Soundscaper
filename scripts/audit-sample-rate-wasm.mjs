/* SPDX-License-Identifier: AGPL-3.0-only */

import { auditEmbeddedMediaWasm } from './lib/audit-embedded-media-wasm.mjs';
import { sampleRateWasmBase64 } from '../src/common/editor/sample-rate/native/resample-wasm.mjs';

await auditEmbeddedMediaWasm({
	native: 'src/common/editor/sample-rate/native',
	archiveName: 'libsamplerate-0.2.2.tar.gz',
	outputName: 'samplerate.wasm',
	base64: sampleRateWasmBase64,
	imports: ['env.emscripten_notify_memory_growth', 'wasi_snapshot_preview1.fd_close',
		'wasi_snapshot_preview1.fd_seek', 'wasi_snapshot_preview1.fd_write'],
	exports: ['scsrc_open', 'scsrc_process', 'src_delete'],
});
