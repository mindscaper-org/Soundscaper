/* SPDX-License-Identifier: AGPL-3.0-only */

import { auditEmbeddedMediaWasm } from './lib/audit-embedded-media-wasm.mjs';
import { oggMetadataWasmBase64 } from '../src/common/editor/ogg/native/metadata-wasm.mjs';

await auditEmbeddedMediaWasm({
	native: 'src/common/editor/ogg/native',
	archiveName: 'libogg-1.3.6.tar.xz',
	outputName: 'ogg.wasm',
	base64: oggMetadataWasmBase64,
	imports: ['env.emscripten_notify_memory_growth'],
	exports: ['scogg_begin_comments', 'scogg_checksum', 'scogg_end_comments', 'scogg_flush_comments', 'scogg_verify_page'],
});
