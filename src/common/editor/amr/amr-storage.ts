/* SPDX-License-Identifier: AGPL-3.0-only */
import { amrProfile, type AmrFormat } from './amr-profile.ts';

// RFC 4867 §5. Each frame has one header octet followed by octet-aligned payload.
const HEADERS = { 'amr-nb': new Uint8Array([35, 33, 65, 77, 82, 10]),
	'amr-wb': new Uint8Array([35, 33, 65, 77, 82, 45, 87, 66, 10]) };
const FRAME_BYTES = {
	'amr-nb': [13, 14, 16, 18, 20, 21, 27, 32, 6, 0, 0, 0, 0, 0, 0, 1],
	'amr-wb': [18, 24, 33, 37, 41, 47, 51, 59, 61, 6, 0, 0, 0, 0, 1, 1],
};

export function amrStorageFormat(bytes: Uint8Array): AmrFormat | null {
	if (HEADERS['amr-nb'].every((value, index) => bytes[index] === value)) return 'amr-nb';
	if (HEADERS['amr-wb'].every((value, index) => bytes[index] === value)) return 'amr-wb';
	return null;
}

export function amrStorageHeader(format: AmrFormat): Uint8Array<ArrayBuffer> {
	return HEADERS[format].slice();
}

export function amrStorageFrameBytes(format: AmrFormat, mode: number): number {
	return FRAME_BYTES[format][mode] ?? 0;
}

export function readAmrStorageFrame(bytes: Uint8Array, offset: number, format: AmrFormat): number | null {
	const header = bytes[offset];
	if (header === undefined || (header & 0x83) !== 0) return null;
	const size = amrStorageFrameBytes(format, (header >> 3) & 15);
	return size > 0 && size <= bytes.length - offset ? size : null;
}

export function inspectAmrStorage(bytes: Uint8Array, maximumFrames = 1_000_000) {
	const format = amrStorageFormat(bytes);
	if (!format) throw new RangeError('Expected single-channel AMR file storage.');
	const headerBytes = HEADERS[format].length;
	let frameCount = 0;
	for (let offset = headerBytes; offset < bytes.length;) {
		const length = readAmrStorageFrame(bytes, offset, format);
		if (length === null || ++frameCount > maximumFrames) throw new RangeError('Invalid or over-limit AMR frame sequence.');
		offset += length;
	}
	if (!frameCount) throw new RangeError('The AMR file contains no frames.');
	const sampleRate = amrProfile(format).sampleRates[0];
	return { format, headerBytes, frameCount, sampleRate, samplesPerFrame: sampleRate / 50 };
}

export function inspectAmrStorageSampleRate(bytes: Uint8Array): number | null {
	if (!amrStorageFormat(bytes)) return null;
	try { return inspectAmrStorage(bytes).sampleRate; } catch { return null; }
}
