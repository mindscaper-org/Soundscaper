/* SPDX-License-Identifier: AGPL-3.0-only */

export const MATROSKA_TRACK_HEADER_PREFIX_BYTES = 1024 * 1024;
const MAXIMUM_ELEMENTS = 4096;
const MAXIMUM_ELEMENT_HEADER_BYTES = 12;
const EBML = 0x1a45dfa3;
const SEGMENT = 0x18538067;
const TRACKS = 0x1654ae6b;
interface Element { readonly id: number; readonly start: number; readonly end: number; readonly complete: boolean }
interface ElementHeader { readonly id: number; readonly start: number; readonly size: number | null }

interface MatroskaAudioTrack {
	readonly index: number;
	readonly number: number | null;
	readonly codecId: string;
	readonly enabled: boolean;
	readonly default: boolean;
	readonly bitDepth: number | null;
}

export function isMatroskaAudioImportCandidate(file: unknown): file is Blob {
	return file instanceof Blob && (('name' in file && typeof file.name === 'string' && /\.mk[av]$/iu.test(file.name))
		|| /^(?:audio|video)\/(?:x-)?matroska(?:;|$)/iu.test(file.type));
}

/** Opus presents 48 kHz PCM. Its optional input-rate field is not a decode clock. */
export function inspectMatroskaOpusSampleRate(input: Uint8Array): number | null {
	const audio = inspectMatroskaAudioTracks(input.subarray(0, MATROSKA_TRACK_HEADER_PREFIX_BYTES))?.filter(track => track.enabled);
	return audio?.length && audio.every(track => track.codecId === 'A_OPUS') ? 48_000 : null;
}

export function primaryMatroskaAudioTrack(tracks: readonly MatroskaAudioTrack[]): MatroskaAudioTrack | null {
	return tracks.find(track => track.enabled && track.default) ?? tracks.find(track => track.enabled) ?? null;
}

/** Inspect complete track headers, skipping media and bounding the number of EBML elements. */
export function inspectMatroskaAudioTracks(bytes: Uint8Array): readonly MatroskaAudioTrack[] | null {
	if (!hasMatroskaSignature(bytes)) return null;
	const { element, tracks } = matroskaTrackParser(bytes);
	for (let offset = 0; offset < bytes.length;) {
		const root = element(offset, bytes.length);
		if (!root) return null;
		if (root.id === SEGMENT) {
			for (let position = root.start; position < root.end;) {
				const child = element(position, root.end);
				if (!child?.complete) return null;
				if (child.id === TRACKS) return tracks(child.start, child.end);
				position = child.end;
			}
			return null;
		}
		if (!root.complete) return null;
		offset = root.end;
	}
	return null;
}

/** Skip sized containers such as padding and attachments without materializing their payloads. */
export async function readMatroskaAudioTracks(
	byteLength: number, read: (start: number, end: number) => Promise<Uint8Array>,
): Promise<readonly MatroskaAudioTrack[] | null> {
	const prefix = await read(0, Math.min(byteLength, MATROSKA_TRACK_HEADER_PREFIX_BYTES));
	if (!hasMatroskaSignature(prefix)) return null;
	const embedded = inspectMatroskaAudioTracks(prefix);
	if (embedded) return embedded;
	let inSegment = false;
	let offset = 0, end = byteLength;
	for (let count = 0; offset < end && count < MAXIMUM_ELEMENTS; count++) {
		const windowEnd = Math.min(end, offset + MAXIMUM_ELEMENT_HEADER_BYTES);
		const bytes = windowEnd <= prefix.length ? prefix.subarray(offset, windowEnd) : await read(offset, windowEnd);
		const element = matroskaElementHeader(bytes, 0, bytes.length);
		if (!element) return null;
		const start = offset + element.start;
		const limit = element.size === null ? end : start + element.size;
		if (!Number.isSafeInteger(limit) || limit > end) return null;
		if (!inSegment && element.id === SEGMENT) {
			inSegment = true;
			offset = start;
			end = limit;
			continue;
		}
		if (element.size === null) return null;
		if (inSegment && element.id === TRACKS) {
			if (element.size > MATROSKA_TRACK_HEADER_PREFIX_BYTES) return null;
			const body = await read(start, limit);
			return body.byteLength === element.size ? matroskaTrackParser(body).tracks(0, body.byteLength) : null;
		}
		offset = limit;
	}
	return null;
}

function hasMatroskaSignature(bytes: Uint8Array): boolean {
	return bytes.length >= 4 && new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0) === EBML;
}

function matroskaElementHeader(bytes: Uint8Array, offset: number, limit: number): ElementHeader | null {
	if (offset >= limit) return null;
	const width = (first: number): number => {
		let width = 1;
		while (width <= 8 && !(first & (128 >>> (width - 1)))) width++;
		return width;
	};
	const idWidth = width(bytes[offset]!);
	if (idWidth > 4 || offset + idWidth >= limit) return null;
	let id = 0;
	for (let index = 0; index < idWidth; index++) id = id * 256 + bytes[offset + index]!;
	offset += idWidth;
	const sizeWidth = width(bytes[offset]!);
	if (sizeWidth > 8 || offset + sizeWidth > limit) return null;
	let size = bytes[offset]! & (255 >>> sizeWidth);
	let unknown = size === (255 >>> sizeWidth);
	for (let index = 1; index < sizeWidth; index++) {
		size = size * 256 + bytes[offset + index]!;
		unknown &&= bytes[offset + index] === 255;
	}
	const start = offset + sizeWidth;
	if (!unknown && (!Number.isSafeInteger(size) || !Number.isSafeInteger(start + size))) return null;
	return { id, start, size: unknown ? null : size };
}

function matroskaTrackParser(bytes: Uint8Array) {
	let elements = 0;
	function element(offset: number, limit: number): Element | null {
		if (++elements > MAXIMUM_ELEMENTS) return null;
		const header = matroskaElementHeader(bytes, offset, limit);
		if (!header) return null;
		const { id, start, size } = header;
		const end = size === null ? limit : Math.min(limit, start + size);
		return { id, start, end, complete: size !== null && start + size <= limit };
	}
	function unsigned(field: Element): number | null {
		if (field.end - field.start > 8) return null;
		let value = 0;
		for (let offset = field.start; offset < field.end; offset++) value = value * 256 + bytes[offset]!;
		return Number.isSafeInteger(value) ? value : null;
	}
	function audioBitDepth(parent: Element): number | null {
		for (let offset = parent.start; offset < parent.end;) {
			const field = element(offset, parent.end);
			if (!field?.complete) return null;
			if (field.id === 0x6264) return unsigned(field);
			offset = field.end;
		}
		return null;
	}
	function tracks(start: number, end: number): readonly MatroskaAudioTrack[] | null {
		const audio: MatroskaAudioTrack[] = [];
		for (let offset = start; offset < end;) {
			const entry = element(offset, end);
			if (!entry?.complete) return null;
			if (entry.id === 0xae) {
				let type: number | null = null, number: number | null = null, enabled: number | null = 1;
				let isDefault: number | null = 1, codecId = '', bitDepth: number | null = null;
				for (let position = entry.start; position < entry.end;) {
					const field = element(position, entry.end);
					if (!field?.complete) return null;
					switch (field.id) {
						case 0x83: type = unsigned(field); break;
						case 0xd7: number = unsigned(field); break;
						case 0xb9: enabled = unsigned(field); break;
						case 0x88: isDefault = unsigned(field); break;
						case 0xe1: bitDepth = audioBitDepth(field); break;
						case 0x86:
							if (field.end - field.start <= 256) codecId = String.fromCharCode(...bytes.subarray(field.start, field.end));
							break;
					}
					position = field.end;
				}
				if (type === null || enabled === null || isDefault === null) return null;
				if (type === 2) audio.push(Object.freeze({ index: audio.length, number,
					codecId, enabled: enabled !== 0, default: isDefault !== 0, bitDepth }));
			}
			offset = entry.end;
		}
		return Object.freeze(audio);
	}
	return { element, tracks };
}
