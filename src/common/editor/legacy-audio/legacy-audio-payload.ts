/* SPDX-License-Identifier: AGPL-3.0-only */

export async function fetchLegacyAudioPayload(): Promise<Uint8Array<ArrayBuffer>> {
	const response = await fetch(new URL('./legacy-audio.wasm', import.meta.url));
	if (!response.ok) throw new Error('The built-in audio codec could not be loaded.');
	return new Uint8Array(await response.arrayBuffer());
}
