/* SPDX-License-Identifier: AGPL-3.0-only */

/** Skip complete leading tags without inspecting their bodies. */
export async function readAfterLeadingId3Tags(first: Uint8Array, fileSize: number,
	read: (offset: number, length: number) => Uint8Array | Promise<Uint8Array>,
): Promise<{ offset: number; bytes: Uint8Array } | null> {
	let offset = 0, bytes = first;
	for (let tags = 0; asciiPrefix(bytes) === 'ID3'; tags++) {
		if (tags >= 16) return null;
		const size = readId3TagLength(bytes);
		if (size === null || offset + size >= fileSize) return null;
		offset += size;
		if (bytes[3] === 4 && (bytes[5]! & 16)) {
			const footer = await read(offset - 10, 10);
			if (asciiPrefix(footer) !== '3DI' || footer.subarray(3).some((byte, index) => byte !== bytes[index + 3])) return null;
		}
		bytes = await read(offset, Math.min(10, fileSize - offset));
	}
	return { offset, bytes };
}

export function readId3TagLength(bytes: Uint8Array): number | null {
	const version = bytes[3], supportedFlags = version === 2 ? 0xc0 : version === 3 ? 0xe0 : version === 4 ? 0xf0 : 0;
	if (bytes.length !== 10 || !supportedFlags || (bytes[5]! & ~supportedFlags) || bytes[4] === 255 || bytes.subarray(6).some(byte => byte > 127)) return null;
	return 10 + bytes.subarray(6).reduce((length, byte) => length * 128 + byte, 0)
		+ (bytes[3] === 4 && (bytes[5]! & 16) ? 10 : 0);
}

function asciiPrefix(bytes: Uint8Array): string {
	return String.fromCharCode(...bytes.subarray(0, 3));
}
