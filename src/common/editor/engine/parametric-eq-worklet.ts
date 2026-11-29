/* SPDX-License-Identifier: AGPL-3.0-only */

import { createAudioWorkletLoadOnce } from '../audio-worklet-load-once.ts';
import { loadParametricEqWasmModule } from '../parametric-eq/wasm-loader.js';

const parametricEqWorklet = createAudioWorkletLoadOnce(async context => {
	const url = await parametricEqWorkletModuleUrl();
	await context.audioWorklet.addModule(String(url));
});
const parametricEqWasmModules = new WeakMap<BaseAudioContext, WebAssembly.Module>();

export function isParametricEqWorkletLoaded(context: BaseAudioContext): boolean {
	return parametricEqWorklet.isLoaded(context);
}

export function getParametricEqWasmModule(context: BaseAudioContext): WebAssembly.Module | undefined {
	return parametricEqWasmModules.get(context);
}

export async function ensureParametricEqWorklet(context: BaseAudioContext): Promise<WebAssembly.Module> {
	if (!context.audioWorklet?.addModule || typeof globalThis.AudioWorkletNode !== 'function') {
		throw new Error('This browser cannot run the parametric EQ without bypassing it.');
	}
	let module = parametricEqWasmModules.get(context);
	if (!(module instanceof WebAssembly.Module)) {
		module = await loadParametricEqWasmModule();
		if (!(module instanceof WebAssembly.Module)) {
			throw new Error('The parametric EQ WASM module could not be compiled.');
		}
		parametricEqWasmModules.set(context, module);
	}
	await parametricEqWorklet.ensure(context);
	return module;
}

async function parametricEqWorkletModuleUrl(): Promise<URL | string> {
	if (import.meta.env?.DEV || import.meta.env?.PROD) {
		const module = await import('../parametric-eq/worklet.js?worker&url');
		return module.default;
	}
	return new URL('../parametric-eq/worklet.js', import.meta.url);
}
