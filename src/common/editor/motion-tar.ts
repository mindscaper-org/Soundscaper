/* SPDX-License-Identifier: AGPL-3.0-only */

const encoder = new TextEncoder();
const BLOCK_BYTES = 512;
const regularFileHeader = new Uint8Array(BLOCK_BYTES);
regularFileHeader.set(encoder.encode('0000644'), 100); // mode
regularFileHeader.set(encoder.encode('0000000'), 108); // uid
regularFileHeader.set(encoder.encode('0000000'), 116); // gid
regularFileHeader.set(encoder.encode('00000000000'), 136); // mtime
regularFileHeader.fill(32, 148, 156); // checksum calculated with spaces here
regularFileHeader[156] = 48; // regular file
regularFileHeader.set(encoder.encode('ustar'), 257);
regularFileHeader.set(encoder.encode('00'), 263);
const regularFileChecksum = regularFileHeader.reduce((sum, byte) => sum + byte, 0);

/** USTAR regular files stream without retaining a directory table or seeking backwards. */
export function motionTarFileHeader(name: string, byteLength: number): Uint8Array {
	if (!/^(?:frames\/frame\d{12}\.png|sequence\.json)$/u.test(name) || !Number.isSafeInteger(byteLength) || byteLength < 0) throw new TypeError('Invalid motion sequence TAR entry.');
	const digits = byteLength.toString(8);
	if (digits.length >= 12) throw new RangeError('Motion TAR entry size exceeds its USTAR header.');
	const header = regularFileHeader.slice();
	const nameBytes = encoder.encode(name);
	const sizeBytes = encoder.encode(digits.padStart(11, '0'));
	header.set(nameBytes, 0);
	header.set(sizeBytes, 124);
	const checksum = regularFileChecksum + nameBytes.reduce((sum, byte) => sum + byte, 0) + sizeBytes.reduce((sum, byte) => sum + byte, 0);
	header.set(encoder.encode(checksum.toString(8).padStart(6, '0')), 148);
	header[154] = 0; header[155] = 32;
	return header;
}
export function motionTarPadding(byteLength: number): Uint8Array { return new Uint8Array((BLOCK_BYTES - byteLength % BLOCK_BYTES) % BLOCK_BYTES); }
