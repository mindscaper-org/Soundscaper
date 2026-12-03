/* SPDX-License-Identifier: AGPL-3.0-only */

import type { LegacyVideoDelivery } from './legacy-video-delivery.ts';

const CONTAINER_MARKERS = {
	h261: [0, 1],
	h263: [0, 0],
	h263plus: [0, 0],
	flv1: [0x46, 0x4c, 0x56, 1],
	mpeg1: [0, 0, 1, 0xba],
	'mpeg2-program': [0, 0, 1, 0xba],
	'mjpeg-avi': [0x52, 0x49, 0x46, 0x46],
	dv: [0x1f, 0x07, 0x00],
	jpeg2000: [],
	rv10: [0x2e, 0x52, 0x4d, 0x46],
	rv20: [0x2e, 0x52, 0x4d, 0x46],
	'mpeg4-visual': [],
} as const satisfies Readonly<Record<LegacyVideoDelivery, readonly number[]>>;

export function validateLegacyVideoOutput(prefix: Uint8Array, byteLength: number, format: LegacyVideoDelivery): void {
	const matches = (offset: number, bytes: readonly number[]) => bytes.every((byte, index) => prefix[offset + index] === byte);
	if (prefix.byteLength < 12 || !matches(0, CONTAINER_MARKERS[format])) invalid();
	switch (format) {
		case 'h261': if ((prefix[2]! & 0xf0) !== 0) invalid(); break;
		case 'h263':
		case 'h263plus': if ((prefix[2]! & 0xfc) !== 0x80) invalid(); break;
		case 'mjpeg-avi':
			if (!matches(8, [0x41, 0x56, 0x49, 0x20])
				|| new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength).getUint32(4, true) + 8 !== byteLength) invalid();
			break;
		case 'dv': if (byteLength % 144_000 !== 0) invalid(); break;
		case 'mpeg4-visual':
		case 'jpeg2000': if (!matches(4, [0x66, 0x74, 0x79, 0x70])) invalid(); break;
	}

	function invalid(): never { throw new Error(`The legacy video encoder returned invalid ${format} output.`); }
}
