/* SPDX-License-Identifier: AGPL-3.0-only */
import type { SndfileWasmFactory, SndfileWasmModule } from '../../sndfile-wasm-pcm.ts';

declare function createSndfileModule(options: Parameters<SndfileWasmFactory>[0] & {
	wasmBinary: Uint8Array<ArrayBuffer>;
}): Promise<SndfileWasmModule>;
export default createSndfileModule;
