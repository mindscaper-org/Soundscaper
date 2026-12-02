/* SPDX-License-Identifier: AGPL-3.0-only */

const HEADER = '3026b2758e66cf11a6d900aa0062ce6c';
const FILE_PROPERTIES = 'a1dcab8c47a9cf118ee400c00c205365';
const STREAM_PROPERTIES = '9107dcb7b7a9cf118ee600c00c205365';
const HEADER_EXTENSION = 'b503bf5f2ea9cf118ee300c00c205365';
const AUDIO_MEDIA = '409e69f84d5bcf11a8fd00805f5c442b';
const DATA = '3626b2758e66cf11a6d900aa0062ce6c';
const ENCRYPTION = new Set([
	'fbb3112223bdd211b4b700a0c955fc6e', '14e68a292226174cb935dae07ee9289c', 'e68a8a430b5b924f8dbb94453f974c00',
]);
const SUPPORTED_TAGS = new Set([0x160, 0x161, 0x163, 0x00a]);
export const MAX_WMA_HEADER_BYTES = 1024 * 1024 - 50;

export interface WmaAsfHeader {
	readonly tag: number;
	readonly channelCount: number;
	readonly sampleRate: number;
	readonly durationSeconds: number;
	readonly streamCount: number;
	readonly blockAlignment: number;
}

export class UnsupportedWmaProfileError extends Error {
	constructor(message: string) { super(message); this.name = 'UnsupportedWmaProfileError'; }
}

export function wmaAsfHeaderByteLength(bytes: Uint8Array): number {
	if (bytes.byteLength < 30 || guid(bytes, 0) !== HEADER) throw invalidAsf();
	const size = Number(viewOf(bytes).getBigUint64(16, true));
	if (size < 30 || size > MAX_WMA_HEADER_BYTES) throw invalidAsf();
	return size;
}

export function inspectWmaAsfHeader(bytes: Uint8Array, fileBytes: number): WmaAsfHeader {
	const headerSize = wmaAsfHeaderByteLength(bytes);
	if (!Number.isSafeInteger(fileBytes) || headerSize + 50 > bytes.byteLength || bytes.byteLength > fileBytes) throw invalidAsf();
	const view = viewOf(bytes);
	const count = view.getUint32(24, true);
	if (count < 2 || count > 4096 || bytes[28] !== 1 || bytes[29] !== 2) throw invalidAsf();
	const fullDataEnd = headerSize + Number(view.getBigUint64(headerSize + 16, true));
	if (guid(bytes, headerSize) !== DATA || !Number.isSafeInteger(fullDataEnd)
		|| fullDataEnd < headerSize + 50 || fullDataEnd > fileBytes) throw invalidAsf();
	let audio: Omit<WmaAsfHeader, 'streamCount' | 'durationSeconds'> | null = null;
	let streamCount = 0;
	let durationSeconds: number | null = null;
	let filePropertiesOffset = 0;
	const inspect = (start: number, end: number, nested: boolean, maximum: number): void => {
		let objects = 0;
		for (let offset = start; offset < end;) {
			if (++objects > maximum || offset + 24 > end) throw invalidAsf();
			const kind = guid(bytes, offset);
			const size = Number(view.getBigUint64(offset + 16, true));
			if (!Number.isSafeInteger(size) || size < 24 || size > end - offset) throw invalidAsf();
			if (ENCRYPTION.has(kind)) throw new UnsupportedWmaProfileError('Protected WMA audio is unsupported.');
			if (kind === FILE_PROPERTIES && !nested) {
				if (durationSeconds !== null || size < 104) throw invalidAsf();
				const declaredSize = view.getBigUint64(offset + 40, true);
				const duration = view.getBigUint64(offset + 64, true);
				const preroll = view.getBigUint64(offset + 80, true);
				durationSeconds = Number(duration - preroll * 10_000n) / 10_000_000;
				if (declaredSize !== BigInt(fileBytes) || durationSeconds <= 0
					|| !Number.isFinite(durationSeconds)) throw invalidAsf();
				filePropertiesOffset = offset + 24;
			}
			if (kind === STREAM_PROPERTIES) {
				if (size < 78) throw invalidAsf();
				streamCount++;
				const flags = view.getUint16(offset + 72, true);
				if (flags & 0x8000) throw new UnsupportedWmaProfileError('Protected WMA audio is unsupported.');
				if (!audio && guid(bytes, offset + 24) === AUDIO_MEDIA) {
					const typeSize = view.getUint32(offset + 64, true);
					const errorSize = view.getUint32(offset + 68, true);
					if (typeSize < 16 || typeSize + errorSize > size - 78 || !(flags & 0x7f)) throw invalidAsf();
					audio = {
						tag: view.getUint16(offset + 78, true), channelCount: view.getUint16(offset + 80, true),
						sampleRate: view.getUint32(offset + 82, true), blockAlignment: view.getUint16(offset + 90, true),
					};
				}
			}
			if (kind === HEADER_EXTENSION && !nested) {
				if (size < 46 || view.getUint32(offset + 42, true) !== size - 46) throw invalidAsf();
				inspect(offset + 46, offset + size, true, 4096);
			}
			offset += size;
		}
		if (!nested && objects !== maximum) throw invalidAsf();
	};
	inspect(30, headerSize, false, count);
	if (!audio || durationSeconds === null || guid(bytes, filePropertiesOffset) !== guid(bytes, headerSize + 24)) throw invalidAsf();
	return Object.freeze({ ...(audio as Omit<WmaAsfHeader, 'streamCount' | 'durationSeconds'>), streamCount, durationSeconds });
}

export function assertBundledWmaSource(header: WmaAsfHeader): void {
	if (header.tag === 0x162) throw new UnsupportedWmaProfileError('This WMA Professional profile is unsupported.');
	if (!SUPPORTED_TAGS.has(header.tag) || header.streamCount !== 1
		|| header.channelCount < 1 || header.channelCount > (header.tag === 0x163 ? 8 : 2)
		|| header.sampleRate < 8000 || header.sampleRate > (header.tag === 0x163 ? 192_000 : 48_000)
		|| header.blockAlignment < 1) throw new UnsupportedWmaProfileError('This WMA profile is unsupported.');
}

function viewOf(bytes: Uint8Array): DataView {
	return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function guid(bytes: Uint8Array, offset: number): string {
	let result = '';
	for (const byte of bytes.subarray(offset, offset + 16)) result += byte.toString(16).padStart(2, '0');
	return result;
}

function invalidAsf(): Error {
	return new Error('The WMA ASF header is malformed or incomplete.');
}
