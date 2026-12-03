/* SPDX-License-Identifier: AGPL-3.0-only */

import { PAL_DV_BYTES_PER_PICTURE, type LegacyVideoDelivery } from './legacy-video-delivery.ts';

export const LEGACY_VIDEO_VERIFICATION_PREFIX_BYTES = 16 * 1024;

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
	if (!Number.isSafeInteger(byteLength) || prefix.byteLength > byteLength || prefix.byteLength < 12
		|| !matches(0, CONTAINER_MARKERS[format])) invalid();
	const view = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength);
	switch (format) {
		case 'h261': if ((prefix[2]! & 0xf0) !== 0) invalid(); break;
		case 'h263':
		case 'h263plus': {
			const sourceFormat = (prefix[4]! >> 2) & 7;
			if ((prefix[2]! & 0xfc) !== 0x80 || (format === 'h263plus' ? sourceFormat !== 7 : sourceFormat < 1 || sourceFormat > 5)) invalid();
			break;
		}
		case 'mpeg1': if ((prefix[4]! & 0xf0) !== 0x20) invalid(); break;
		case 'mpeg2-program': if ((prefix[4]! & 0xc0) !== 0x40) invalid(); break;
		case 'mjpeg-avi':
			if (!matches(8, [0x41, 0x56, 0x49, 0x20]) || view.getUint32(4, true) + 8 !== byteLength
				|| !hasMotionJpegStream(view)) invalid();
			break;
		case 'flv1':
			if (prefix.byteLength < 13 || (prefix[4] !== 1 && prefix[4] !== 5) || view.getUint32(5) !== 9
				|| view.getUint32(9) !== 0) invalid();
			break;
		case 'rv10':
		case 'rv20': if (!hasRealVideoStream(view, format === 'rv10' ? 0x52563130 : 0x52563230)) invalid(); break;
		case 'dv': if (byteLength % PAL_DV_BYTES_PER_PICTURE !== 0) invalid(); break;
		case 'mpeg4-visual':
		case 'jpeg2000': if (!matches(4, [0x66, 0x74, 0x79, 0x70]) || view.getUint32(0) < 16 || view.getUint32(0) > byteLength) invalid(); break;
	}

	function invalid(): never { throw new Error(`The legacy video encoder returned invalid ${format} output.`); }
}

function hasMotionJpegStream(view: DataView): boolean {
	if (view.byteLength < 24 || view.getUint32(12) !== 0x4c495354 || view.getUint32(20) !== 0x6864726c) return false;
	const headerEnd = 20 + view.getUint32(16, true);
	if (headerEnd > view.byteLength) return false;
	for (let offset = 24; offset + 8 <= headerEnd;) {
		const size = view.getUint32(offset + 4, true);
		const next = offset + 8 + size + size % 2;
		if (next > headerEnd) return false;
		if (size >= 20 && view.getUint32(offset) === 0x4c495354 && view.getUint32(offset + 8) === 0x7374726c) {
			const listEnd = offset + 8 + size;
			for (let child = offset + 12; child + 8 <= listEnd;) {
				const childSize = view.getUint32(child + 4, true);
				const following = child + 8 + childSize + childSize % 2;
				if (following > listEnd) return false;
				if (view.getUint32(child) === 0x73747268 && childSize >= 8 && view.getUint32(child + 8) === 0x76696473) {
					return view.getUint32(child + 12) === 0x4d4a5047;
				}
				child = following;
			}
		}
		offset = next;
	}
	return false;
}

function hasRealVideoStream(view: DataView, codec: number): boolean {
	for (let offset = 0; offset + 10 <= view.byteLength;) {
		const end = offset + view.getUint32(offset + 4);
		if (end < offset + 10 || end > view.byteLength) return false;
		if (view.getUint32(offset) === 0x4d445052 && end >= offset + 42) {
			const name = offset + 40;
			const mime = name + 1 + view.getUint8(name);
			if (mime >= end) return false;
			const dataLength = mime + 1 + view.getUint8(mime);
			if (dataLength + 16 > end || view.getUint32(dataLength) > end - dataLength - 4) return false;
			return view.getUint32(dataLength + 8) === 0x5649444f && view.getUint32(dataLength + 12) === codec;
		}
		offset = end;
	}
	return false;
}

export function isLegacyIsoDelivery(format: LegacyVideoDelivery): boolean {
	return format === 'jpeg2000' || format === 'mpeg4-visual';
}
