/* SPDX-License-Identifier: AGPL-3.0-only */

import { AMR_WASM_BYTES, AMR_WASM_IMPORTS, AMR_WASM_SHA256, bindAmrCodec, createAmrEncodeSession } from './amr-codec.ts';
import { amrProfile, type AmrFormat } from './amr-profile.ts';
import { LARGE_AUDIO_DURATION_SECONDS } from '../large-audio-policy.ts';

type AmrPayloadLoader = () => Promise<Uint8Array>;

/** Authenticate the fixed codec and give it no file or network authority. */
export async function openBrowserAmrEncode(
	format: AmrFormat, sampleRate: number, channelCount: number, frameCount: number, bitrateKbps: number,
	load: AmrPayloadLoader = fetchAmrPayload,
) {
	const profile = amrProfile(format);
	if (sampleRate !== profile.sampleRates[0] || channelCount !== 1 || !profile.bitrates.includes(bitrateKbps)
		|| !Number.isSafeInteger(frameCount) || frameCount < 1 || frameCount > sampleRate * LARGE_AUDIO_DURATION_SECONDS) {
		throw new RangeError('The AMR encode settings do not match single-channel speech storage.');
	}
	const bytes = await load();
	if (bytes.byteLength !== AMR_WASM_BYTES) throw new RangeError('The AMR payload byte length changed.');
	const owned = Uint8Array.from(bytes);
	const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', owned)), byte => byte.toString(16).padStart(2, '0')).join('');
	if (digest !== AMR_WASM_SHA256) throw new Error('The AMR payload did not match its SHA-256 pin.');
	const module = await WebAssembly.compile(owned);
	const entries = WebAssembly.Module.imports(module);
	const namespace = 'wasi_snapshot_preview1';
	const imports: Record<string, () => number> = {};
	if (entries.length !== Object.keys(AMR_WASM_IMPORTS).length) throw new Error('The AMR payload has unexpected imports.');
	for (const { module: name, name: field, kind } of entries) {
		const key = `${namespace}.${field}`;
		if (name !== namespace || kind !== 'function' || !Object.hasOwn(AMR_WASM_IMPORTS, key)) {
			throw new Error('The AMR payload has unexpected imports.');
		}
		imports[field] = AMR_WASM_IMPORTS[key as keyof typeof AMR_WASM_IMPORTS];
	}
	const instance = await WebAssembly.instantiate(module, { [namespace]: imports });
	return createAmrEncodeSession(bindAmrCodec(instance.exports), format, bitrateKbps, frameCount, sampleRate);
}

async function fetchAmrPayload(): Promise<Uint8Array> {
	const response = await fetch(new URL('./amr.wasm', import.meta.url));
	if (!response.ok) throw new Error('The built-in AMR codec could not be loaded.');
	return new Uint8Array(await response.arrayBuffer());
}
