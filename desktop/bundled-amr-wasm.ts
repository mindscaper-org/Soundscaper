/* SPDX-License-Identifier: AGPL-3.0-only */

import { AMR_WASM_IMPORTS, bindAmrCodec } from '../src/common/editor/amr/amr-codec.ts';
import { instantiateDirectBundledAudioCodecWasm } from './direct-bundled-audio-codec-wasm.ts';

export { AMR_WASM_BYTES, AMR_WASM_SHA256, createAmrEncodeSession } from '../src/common/editor/amr/amr-codec.ts';

export async function openBundledAmrWasm(payload: Uint8Array) {
	const exports = await instantiateDirectBundledAudioCodecWasm(payload, AMR_WASM_IMPORTS,
		key => new Error(`The AMR payload imports unsupported authority ${key}.`), { expectedImportCount: Object.keys(AMR_WASM_IMPORTS).length });
	return bindAmrCodec(exports);
}
