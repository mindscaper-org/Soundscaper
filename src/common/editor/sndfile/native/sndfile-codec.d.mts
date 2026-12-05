/* SPDX-License-Identifier: AGPL-3.0-only */
import type { SndfileWasmFactory, SndfileWasmModule } from '../../sndfile-wasm-pcm.ts';

declare function createSndfileModule(options: Parameters<SndfileWasmFactory>[0] & {
	wasmBinary: Uint8Array<ArrayBuffer>;
	writeOutput?(source: Uint8Array, offset: number): number;
}): Promise<SndfileWasmModule & Readonly<{
	_scsnd_transcode(size: number, inputFormat: number, inputRate: number, inputChannels: number,
		outputFormat: number, maximumOutput: number): number;
}>>;
export default createSndfileModule;
