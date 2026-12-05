/* SPDX-License-Identifier: AGPL-3.0-only */

import { ebuR128WasmBase64 } from './native/k-weighting-wasm.mjs';

export const EBU_WEIGHTING_BLOCK_FRAMES = 1_024;

interface EbuWeightingExports {
	readonly memory: WebAssembly.Memory;
	_initialize(): void;
	malloc(bytes: number): number;
	scebu_open(channels: number, rate: number): number;
	scebu_weight(state: number, samples: number, frames: number, weights: number, energy: number): number;
}

let compiled: WebAssembly.Module | undefined;

export function loadEbuWeightingModule(): WebAssembly.Module {
	return compiled ??= new WebAssembly.Module(Uint8Array.from(atob(ebuR128WasmBase64), character => character.charCodeAt(0)));
}

/** Apply libebur128's K-weighting before the editor's live and programme windows. */
export function createEbuWeighting(rate: number, channelCount: number, module: WebAssembly.Module = loadEbuWeightingModule()) {
	const api = new WebAssembly.Instance(module, {
		env: { emscripten_notify_memory_growth() {} },
	}).exports as unknown as EbuWeightingExports;
	api._initialize();
	const state = api.scebu_open(channelCount, rate);
	const input = api.malloc(EBU_WEIGHTING_BLOCK_FRAMES * channelCount * Float64Array.BYTES_PER_ELEMENT);
	const weighted = api.malloc(EBU_WEIGHTING_BLOCK_FRAMES * Float64Array.BYTES_PER_ELEMENT);
	const weights = api.malloc(channelCount * Float64Array.BYTES_PER_ELEMENT);
	if (!state || !input || !weighted || !weights) throw new RangeError('libebur128 could not allocate the loudness filter.');
	const pcm = new Float64Array(api.memory.buffer, input, EBU_WEIGHTING_BLOCK_FRAMES * channelCount);
	const gains = new Float64Array(api.memory.buffer, weights, channelCount);
	const energies = new Float64Array(api.memory.buffer, weighted, EBU_WEIGHTING_BLOCK_FRAMES);

	return (channels: readonly (ArrayLike<number>)[], from: number, count: number, gain: number, channelWeights: readonly number[]) => {
		gains.set(channelWeights);
		for (let frame = 0; frame < count; frame++) {
			for (let channel = 0; channel < channelCount; channel++) {
				pcm[frame * channelCount + channel] = channels[channel]![from + frame]! * gain;
			}
		}
		if (!api.scebu_weight(state, input, count, weights, weighted)) throw new RangeError('The loudness filter block exceeds its bound.');
		return energies;
	};
}
