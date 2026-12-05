/* SPDX-License-Identifier: AGPL-3.0-only */

export const SD2_MAXIMUM_RESOURCE_BYTES = 16 * 1024 ** 2;
export const SD2_MAXIMUM_AUDIO_BYTES = 65 * 1024 ** 3;
const APPLE_DOUBLE_MAGIC = 0x00051607;
const RESOURCE_ENTRY = 2;
const SD2_FILE_TYPE = 0x53643266; // 'Sd2f'

interface Sd2Geometry {
	readonly sampleBytes: number;
	readonly sampleRate: number;
	readonly channelCount: number;
}

export function parseSd2Resource(bytes: Uint8Array): Sd2Geometry {
	const fork = resourceView(bytes);
	const dataStart = fork.getUint32(0);
	const mapStart = fork.getUint32(4);
	const dataEnd = dataStart + fork.getUint32(8);
	const mapEnd = mapStart + fork.getUint32(12);
	if (dataStart < 16 || dataEnd > mapStart || mapStart + 28 > mapEnd || mapEnd > fork.byteLength) invalidFork();

	const typeList = mapStart + fork.getUint16(mapStart + 24);
	const nameList = mapStart + fork.getUint16(mapStart + 26);
	if (typeList < mapStart + 28 || typeList + 2 > nameList || nameList > mapEnd) invalidFork();
	const typeCount = fork.getInt16(typeList) + 1;
	const typesEnd = typeList + 2 + typeCount * 8;
	if (typeCount < 1 || typesEnd > nameList) invalidFork();
	for (let type = typeList + 2; type < typesEnd; type += 8) {
		if (fork.getUint32(type) !== 0x53545220) continue; // 'STR '
		const refs = typeList + fork.getUint16(type + 6);
		const refsEnd = refs + (fork.getUint16(type + 4) + 1) * 12;
		if (refs < typesEnd || refsEnd > nameList) invalidFork();
		return parseGeometry(fork, refs, refsEnd, dataStart, dataEnd);
	}
	return invalidFork();
}

function parseGeometry(fork: DataView, refs: number, refsEnd: number, dataStart: number, dataEnd: number): Sd2Geometry {
	const fields = new Map<number, number>();
	for (let offset = refs; offset < refsEnd; offset += 12) {
		const id = fork.getUint16(offset);
		if (id < 1000 || id > 1002) continue;
		if (fields.has(id)) invalidFork();
		const data = dataStart + (fork.getUint32(offset + 4) & 0x00ff_ffff);
		if (data + 5 > dataEnd) invalidFork();
		const resourceLength = fork.getUint32(data);
		const length = fork.getUint8(data + 4);
		if (resourceLength < length + 1 || data + 4 + resourceLength > dataEnd || length > 24) invalidFork();
		const value = String.fromCharCode(...new Uint8Array(fork.buffer, fork.byteOffset + data + 5, length));
		if (!(id === 1001 ? /^\d+(?:\.\d+)?$/u : /^\d+$/u).test(value)) invalidFork();
		fields.set(id, Number(value));
	}
	const sampleBytes = fields.get(1000) ?? 0;
	const sampleRate = Math.round(fields.get(1001) ?? 0);
	const channelCount = fields.get(1002) ?? 0;
	if (sampleBytes < 1 || sampleBytes > 4 || sampleRate < 1 || sampleRate > 384_000 || channelCount < 1 || channelCount > 32) invalidFork();
	return { sampleBytes, sampleRate, channelCount };
}

function resourceView(bytes: Uint8Array): DataView {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (view.byteLength < 16 || view.byteLength > SD2_MAXIMUM_RESOURCE_BYTES) invalidFork();
	if (view.getUint32(0) !== APPLE_DOUBLE_MAGIC) return view;
	// RFC 1740. Entry offsets are relative to the wrapper, regardless of entry order.
	if (view.byteLength < 26 || ![0x00010000, 0x00020000].includes(view.getUint32(4))) invalidFork();
	const entriesEnd = 26 + view.getUint16(24) * 12;
	if (entriesEnd > view.byteLength) invalidFork();
	let resource: DataView | undefined;
	for (let entry = 26; entry < entriesEnd; entry += 12) {
		if (view.getUint32(entry) !== RESOURCE_ENTRY) continue;
		const start = view.getUint32(entry + 4);
		const length = view.getUint32(entry + 8);
		if (resource || start < entriesEnd || length < 16 || start + length > view.byteLength) invalidFork();
		resource = new DataView(view.buffer, view.byteOffset + start, length);
	}
	return resource ?? invalidFork();
}

export function appleDoubleSd2Resource(resource: Uint8Array): Uint8Array {
	const resourceStart = 82;
	const bytes = new Uint8Array(resourceStart + resource.byteLength);
	const view = new DataView(bytes.buffer);
	view.setUint32(0, APPLE_DOUBLE_MAGIC);
	view.setUint32(4, 0x00020000);
	view.setUint16(24, 2);
	view.setUint32(26, 9); // Finder information.
	view.setUint32(30, 50);
	view.setUint32(34, 32);
	view.setUint32(38, RESOURCE_ENTRY);
	view.setUint32(42, resourceStart);
	view.setUint32(46, resource.byteLength);
	view.setUint32(50, SD2_FILE_TYPE);
	bytes.set(resource, resourceStart);
	return bytes;
}

function invalidFork(): never {
	throw new Error('The Sound Designer II resource fork is invalid.');
}
