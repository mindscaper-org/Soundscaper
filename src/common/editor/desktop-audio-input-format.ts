/* SPDX-License-Identifier: AGPL-3.0-only */
import { desktopAudioDecodeFormat, hasAdtsAudioSync, inspectDesktopCompandedWaveFormat, type DesktopAudioDecodeFormat } from '../../../desktop/desktop-audio-decode-formats.ts';
import { canonicalMediaExportFormat } from './media-export.js';
import { amrStorageFormat } from './amr/amr-storage.ts';
import { readAc3Syncframe } from './ac3/ac3-syncframes.ts';
import { inspectDtsStorageFormat } from './dts-audio-sample-rate.ts';
import { inspectMatroskaAudioTracks, MATROSKA_TRACK_HEADER_PREFIX_BYTES } from './matroska-audio-tracks.ts';

const MIME_FORMATS: Readonly<Record<string, DesktopAudioDecodeFormat>> = Object.freeze({
	'audio/amr': 'amr-nb', 'audio/amr-wb': 'amr-wb', 'audio/amr-wb+': 'amr-wbplus-core',
	'audio/ac3': 'ac3', 'audio/x-ac3': 'ac3',
	'audio/flac': 'flac', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg-vorbis',
	'audio/opus': 'opus', 'audio/wavpack': 'wavpack', 'audio/x-wavpack': 'wavpack',
	'audio/mp4': 'aac-m4a', 'audio/aac': 'aac-m4a',
	'audio/x-ms-wma': 'wma', 'audio/x-matroska': 'matroska', 'audio/matroska': 'matroska',
	'video/x-matroska': 'matroska', 'video/matroska': 'matroska',
});
const EXTENSION_FORMATS: Readonly<Record<string, DesktopAudioDecodeFormat>> = Object.freeze({
	flac: 'flac', mp3: 'mp3', ogg: 'ogg-vorbis', oga: 'ogg-vorbis', opus: 'opus',
	wv: 'wavpack', wavpack: 'wavpack', mp2: 'mp2', aac: 'aac-m4a', m4a: 'aac-m4a', mp4: 'aac-m4a',
	amr: 'amr-nb', awb: 'amr-wb', 'wb+': 'amr-wbplus-core', ac3: 'ac3', mka: 'matroska', mkv: 'matroska', wma: 'wma',
});

export function identifyDesktopAudioInput(file: Blob | ArrayBuffer | ArrayBufferView, bytes: Uint8Array,
	explicit: unknown,
): DesktopAudioDecodeFormat {
	if (explicit === 'amr-wbplus-core') return explicit;
	if (explicit !== undefined) return desktopAudioDecodeFormat(canonicalMediaExportFormat(explicit));
	const fileName = file instanceof Blob && 'name' in file && typeof file.name === 'string' ? file.name : '';
	const extension = /\.([A-Za-z0-9]+\+?)$/u.exec(fileName)?.[1]?.toLowerCase();
	const amr = amrStorageFormat(bytes);
	if (amr) return amr;
	const signature = signatureFormat(bytes);
	if (signature === 'matroska') return signature;
	if ((extension === 'ogg' || extension === 'oga') && signature === 'opus') return signature;
	if (extension && EXTENSION_FORMATS[extension]) return EXTENSION_FORMATS[extension];
	if (signature !== null) return signature;
	const mimeType = file instanceof Blob ? file.type.split(';', 1)[0]?.trim().toLowerCase() : '';
	if (mimeType && MIME_FORMATS[mimeType]) return MIME_FORMATS[mimeType];
	throw new TypeError('The desktop audio runtime cannot determine the compressed input format.');
}

function signatureFormat(bytes: Uint8Array): DesktopAudioDecodeFormat | null {
	if (inspectMatroskaAudioTracks(bytes.subarray(0, MATROSKA_TRACK_HEADER_PREFIX_BYTES))?.length) return 'matroska';
	const dts = inspectDtsStorageFormat(bytes);
	if (dts) return dts;
	if (readAc3Syncframe(bytes)) return 'ac3';
	const wave = inspectDesktopCompandedWaveFormat(bytes);
	if (wave) return wave;
	if (ascii(bytes, 0, 4) === 'fLaC') return 'flac';
	if (ascii(bytes, 0, 4) === 'wvpk') return 'wavpack';
	if (ascii(bytes, 0, 4) === 'OggS') {
		if (containsAscii(bytes.subarray(0, Math.min(bytes.byteLength, 256)), 'OpusHead')) return 'opus';
		return 'ogg-vorbis';
	}
	if (ascii(bytes, 0, 3) === 'ID3') return 'mp3';
	if (bytes.byteLength >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0) {
		const layer = (bytes[1]! >> 1) & 0x03;
		if (layer === 2) return 'mp2';
		if (layer === 1) return 'mp3';
	}
	if (ascii(bytes, 4, 4) === 'ftyp' || hasAdtsAudioSync(bytes)) return 'aac-m4a';
	return null;
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
	if (offset + length > bytes.byteLength) return '';
	let value = '';
	for (let index = 0; index < length; index += 1) value += String.fromCharCode(bytes[offset + index]!);
	return value;
}

function containsAscii(bytes: Uint8Array, expected: string): boolean {
	const needle = new TextEncoder().encode(expected);
	for (let offset = 0; offset <= bytes.byteLength - needle.byteLength; offset += 1) {
		if (needle.every((value, index) => bytes[offset + index] === value)) return true;
	}
	return false;
}
