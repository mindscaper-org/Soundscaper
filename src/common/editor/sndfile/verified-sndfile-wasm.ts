/* SPDX-License-Identifier: AGPL-3.0-only */

import manifest from './source-manifest.json';

export async function verifiedSndfileWasm(): Promise<Uint8Array<ArrayBuffer>> {
	const response = await fetch(new URL('./native/sndfile-codec.wasm', import.meta.url));
	if (!response.ok) throw new Error('The libsndfile decoder is unavailable.');
	const bytes = new Uint8Array(await response.arrayBuffer());
	const pin = manifest.files['sndfile-codec.wasm'];
	if (bytes.byteLength !== pin.byteLength) throw new Error('The libsndfile codec size changed.');
	const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
	if (Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('') !== pin.sha256) {
		throw new Error('The libsndfile codec failed its integrity check.');
	}
	return bytes;
}
