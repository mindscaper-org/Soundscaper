/* SPDX-License-Identifier: AGPL-3.0-only */

const HEADER = '3026b2758e66cf11a6d900aa0062ce6c';
const DATA = '3626b2758e66cf11a6d900aa0062ce6c';
export const ASF_FILE_PROPERTIES = 'a1dcab8c47a9cf118ee400c00c205365';
export const ASF_STREAM_PROPERTIES = '9107dcb7b7a9cf118ee600c00c205365';
export const ASF_AUDIO_MEDIA = '409e69f84d5bcf11a8fd00805f5c442b';

interface AsfObject { readonly kind: string; readonly offset: number; readonly size: number }

function guid(view: DataView, offset: number): string {
	let result = '';
	for (let i = 0; i < 16; i++) result += view.getUint8(offset + i).toString(16).padStart(2, '0');
	return result;
}

export function asfHeaderByteLength(bytes: Uint8Array, maximum: number): number {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (view.byteLength < 30 || guid(view, 0) !== HEADER) invalid();
	const size = Number(view.getBigUint64(16, true));
	if (size < 30 || size > maximum) invalid();
	return size;
}

export function readAsfHeader(bytes: Uint8Array, fileBytes: number, maximum: number, maximumObjects: number) {
	const dataOffset = asfHeaderByteLength(bytes, maximum);
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (!Number.isSafeInteger(fileBytes) || view.byteLength > fileBytes || dataOffset + 50 > view.byteLength
		|| guid(view, dataOffset) !== DATA || bytes[28] !== 1 || bytes[29] !== 2) invalid();
	const dataBytes = view.getBigUint64(dataOffset + 16, true);
	const count = view.getUint32(24, true);
	if (count < 2 || count > maximumObjects || dataBytes < 50n || dataBytes > BigInt(fileBytes - dataOffset)) invalid();
	return { view, fileBytes, dataOffset, dataBytes, count, objects: asfObjects(view, 30, dataOffset, count, count) };
}

export function* asfObjects(view: DataView, start: number, end: number, limit: number, expected?: number): Generator<AsfObject> {
	let count = 0;
	for (let offset = start; offset < end;) {
		if (++count > limit || end - offset < 24) invalid();
		const size = Number(view.getBigUint64(offset + 16, true));
		if (size < 24 || size > end - offset) invalid();
		yield { offset, size, kind: guid(view, offset) };
		offset += size;
	}
	if (expected !== undefined && count !== expected) invalid();
}

export function asfDurationSeconds(header: ReturnType<typeof readAsfHeader>, { offset, size }: AsfObject, finalized: boolean): number {
	const { view, fileBytes, dataOffset, dataBytes } = header;
	if (size < 104 || view.getBigUint64(offset + 40, true) !== BigInt(fileBytes)
		|| guid(view, offset + 24) !== guid(view, dataOffset + 24)) invalid();
	if (finalized) {
		const packets = view.getBigUint64(dataOffset + 40, true);
		const packetSize = view.getUint32(offset + 92, true);
		if (size !== 104 || packets < 1n || view.getBigUint64(offset + 56, true) !== packets || view.getUint32(offset + 88, true) !== 2
			|| packetSize < 256 || packetSize !== view.getUint32(offset + 96, true) || packets * BigInt(packetSize) !== dataBytes - 50n) invalid();
	}
	const duration = view.getBigUint64(offset + 64, true) - view.getBigUint64(offset + 80, true) * 10_000n;
	if (duration <= 0n) invalid();
	return Number(duration) / 10_000_000;
}

export function asfStreamProperties(view: DataView, { offset, size }: AsfObject) {
	if (size < 78) invalid();
	const typeBytes = view.getUint32(offset + 64, true);
	const flags = view.getUint16(offset + 72, true);
	const id = flags & 0x7f;
	if (!id || typeBytes + view.getUint32(offset + 68, true) > size - 78) invalid();
	return { id, encrypted: Boolean(flags & 0x8000), media: guid(view, offset + 24), start: offset + 78, typeBytes };
}

function invalid(): never {
	throw new Error('The ASF header is malformed or incomplete.');
}
