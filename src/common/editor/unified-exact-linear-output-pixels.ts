/* SPDX-License-Identifier: AGPL-3.0-only */

/** Ordinary output planes can encode opaque pixels directly and clear transparent pixels. */
export function encodeLinearOutputPixels(pixels: Uint8Array, source: Float64Array, encode: (channel: number) => number): void {
	for (let offset = 0; offset < pixels.length; offset += 4) {
		const alpha = source[offset + 3]!;
		if (alpha >= 1) {
			pixels[offset] = encode(source[offset]!);
			pixels[offset + 1] = encode(source[offset + 1]!);
			pixels[offset + 2] = encode(source[offset + 2]!);
			pixels[offset + 3] = 255;
		} else if (alpha > 1e-12) {
			pixels[offset] = encode(source[offset]! / alpha);
			pixels[offset + 1] = encode(source[offset + 1]! / alpha);
			pixels[offset + 2] = encode(source[offset + 2]! / alpha);
			pixels[offset + 3] = Math.round(alpha * 255);
		} else {
			pixels[offset] = 0;
			pixels[offset + 1] = 0;
			pixels[offset + 2] = 0;
			pixels[offset + 3] = 0;
		}
	}
}
