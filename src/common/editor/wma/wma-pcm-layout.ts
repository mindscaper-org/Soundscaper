/* SPDX-License-Identifier: AGPL-3.0-only */

/** Header for the private desktop scratch file followed by interleaved little-endian float32 PCM. */
export const WMA_PCM_HEADER_BYTES = 16;

export function readWmaPcmHeader(bytes: Uint8Array, byteLength: number) {
	if (bytes.byteLength !== WMA_PCM_HEADER_BYTES) throw invalidHeader();
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const sampleRate = view.getUint32(0, true);
	const channelCount = view.getUint32(4, true);
	const frameCount = Number(view.getBigUint64(8, true));
	if (sampleRate < 8000 || sampleRate > 192_000 || channelCount < 1 || channelCount > 8
		|| !Number.isSafeInteger(frameCount) || frameCount < 1
		|| WMA_PCM_HEADER_BYTES + frameCount * channelCount * 4 !== byteLength) throw invalidHeader();
	return Object.freeze({ sampleRate, channelCount, frameCount });
}

export function writeWmaPcmHeader(sampleRate: number, channelCount: number, frameCount: number): Uint8Array<ArrayBuffer> {
	const bytes = new Uint8Array(WMA_PCM_HEADER_BYTES);
	const view = new DataView(bytes.buffer);
	view.setUint32(0, sampleRate, true);
	view.setUint32(4, channelCount, true);
	view.setBigUint64(8, BigInt(frameCount), true);
	readWmaPcmHeader(bytes, WMA_PCM_HEADER_BYTES + frameCount * channelCount * 4);
	return bytes;
}

function invalidHeader(): Error { return new Error('The staged WMA PCM has invalid geometry.'); }
