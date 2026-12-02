/* SPDX-License-Identifier: AGPL-3.0-only */

export async function fetchWmaPayload(): Promise<Uint8Array<ArrayBuffer>> {
	const response = await fetch(new URL('./wma.wasm', import.meta.url));
	if (!response.ok) throw new Error('The built-in WMA codec could not be loaded.');
	return new Uint8Array(await response.arrayBuffer());
}
