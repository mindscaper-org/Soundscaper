/* SPDX-License-Identifier: AGPL-3.0-only */

import { ASF_AUDIO_MEDIA, ASF_FILE_PROPERTIES, ASF_STREAM_PROPERTIES, asfDurationSeconds, asfHeaderByteLength,
	asfObjects, asfStreamProperties, readAsfHeader } from '../asf-header.ts';

const HEADER_EXTENSION = 'b503bf5f2ea9cf118ee300c00c205365';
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
	return asfHeaderByteLength(bytes, MAX_WMA_HEADER_BYTES);
}

export function inspectWmaAsfHeader(bytes: Uint8Array, fileBytes: number, options?: { readonly finalizedOutput: boolean }): WmaAsfHeader {
	const header = readAsfHeader(bytes, fileBytes, MAX_WMA_HEADER_BYTES, 4096);
	const { view } = header;
	let audio: Omit<WmaAsfHeader, 'streamCount' | 'durationSeconds'> | null = null;
	let streamCount = 0;
	let durationSeconds: number | null = null;
	// Header extensions can contain additional streams and protection objects.
	function* objects() {
		for (const object of header.objects) {
			yield object;
			if (object.kind === HEADER_EXTENSION) {
				const { offset, size } = object;
				if (size < 46 || view.getUint32(offset + 42, true) !== size - 46) throw invalidAsf();
				for (const child of asfObjects(view, offset + 46, offset + size, 4096)) {
					if (child.kind !== ASF_FILE_PROPERTIES) yield child;
				}
			}
		}
	}
	for (const object of objects()) {
		if (ENCRYPTION.has(object.kind)) throw new UnsupportedWmaProfileError('Protected WMA audio is unsupported.');
		if (object.kind === ASF_FILE_PROPERTIES) {
			if (durationSeconds !== null) throw invalidAsf();
			durationSeconds = asfDurationSeconds(header, object, options?.finalizedOutput === true);
		}
		if (object.kind === ASF_STREAM_PROPERTIES) {
			const { encrypted, media, typeBytes, start } = asfStreamProperties(view, object);
			if (encrypted) throw new UnsupportedWmaProfileError('Protected WMA audio is unsupported.');
			streamCount++;
			if (!audio && media === ASF_AUDIO_MEDIA) {
				if (typeBytes < 16) throw invalidAsf();
				audio = { tag: view.getUint16(start, true), channelCount: view.getUint16(start + 2, true),
					sampleRate: view.getUint32(start + 4, true), blockAlignment: view.getUint16(start + 12, true) };
			}
		}
	}
	if (!audio || durationSeconds === null) throw invalidAsf();
	return Object.freeze({ ...audio, streamCount, durationSeconds });
}

export function assertBundledWmaSource(header: WmaAsfHeader): void {
	if (header.tag === 0x162) throw new UnsupportedWmaProfileError('This WMA Professional profile is unsupported.');
	if (!SUPPORTED_TAGS.has(header.tag) || header.streamCount !== 1
		|| header.channelCount < 1 || header.channelCount > (header.tag === 0x163 ? 8 : 2)
		|| header.sampleRate < 8000 || header.sampleRate > (header.tag === 0x163 ? 192_000 : 48_000)
		|| header.blockAlignment < 1) throw new UnsupportedWmaProfileError('This WMA profile is unsupported.');
}

function invalidAsf(): Error {
	return new Error('The WMA ASF header is malformed or incomplete.');
}
