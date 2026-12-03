/* SPDX-License-Identifier: AGPL-3.0-only */
import { raceAbortableRead } from '../../foundation/abort-race.ts';
import { readAc3Syncframe } from '../ac3/ac3-syncframes.ts';
import { amrStorageFormat } from '../amr/amr-storage.ts';
import { inspectDtsAudioSampleRate, inspectDtsStorageFormat } from '../dts-audio-sample-rate.ts';
import { LEGACY_AUDIO_IMPORT_FILE_TYPES } from '../import-file-extensions.ts';
import { isWmaImportCandidate } from '../streamed-audio-import-file.ts';
import type { LegacyAudioImportFormat } from './legacy-audio-profile.ts';

const RAW_FORMATS = new Map<string, LegacyAudioImportFormat>([
	['.aptx', 'aptx'], ['.aptxhd', 'aptx-hd'], ['.aptx-hd', 'aptx-hd'], ['.g722', 'g722'], ['.g723', 'g723-1'],
	['.g7231', 'g723-1'], ['.g723_1', 'g723-1'], ['.tco', 'g723-1'], ['.rco', 'g723-1'], ['.g726', 'g726'],
	['.g726le', 'g726le'], ['.g729', 'g729'],
]);
const FORMATS_BY_MIME = new Map<string, LegacyAudioImportFormat>(Array.from(RAW_FORMATS, ([suffix, format]) => [
	LEGACY_AUDIO_IMPORT_FILE_TYPES[suffix as keyof typeof LEGACY_AUDIO_IMPORT_FILE_TYPES], format,
]));
const VOICE_WAVE_TAGS = new Set([0x0006, 0x0007, 0x0014, 0x0040, 0x0042, 0x0045, 0x0064, 0x0083, 0x0111, 0x028f, 0x2222, 0x729a, 0xa100]);
const ATRAC3PLUS_WAVE_GUID = [0xbf, 0xaa, 0x23, 0xe9, 0x58, 0xcb, 0x71, 0x44, 0xa1, 0x19, 0xff, 0xfa, 0x01, 0xe4, 0xce, 0x62];
const WAVE_PROBE_END = 1024 * 1024;

/** Identify closed decoder profiles without reading compressed packets or opening the codec. */
export async function inspectLegacyAudioImportFormat(file: Blob, options: Readonly<{
	readonly desktop?: boolean;
	readonly signal?: AbortSignal;
}> = {}): Promise<LegacyAudioImportFormat | null> {
	const { desktop, signal } = options;
	signal?.throwIfAborted();
	if (!(file instanceof Blob) || file.size < 1) return null;
	const name = 'name' in file && typeof file.name === 'string' ? file.name.toLowerCase() : '';
	const suffix = /\.[\w-]+$/u.exec(name)?.[0] ?? '';
	const mime = file.type.split(';', 1)[0]?.trim().toLowerCase() ?? '';
	const rawFormat = RAW_FORMATS.get(suffix) ?? (!suffix ? FORMATS_BY_MIME.get(mime) : undefined);
	if (rawFormat) return rawFormat;
	if (isWmaImportCandidate(file)) return inspectWmaProfessional(file, signal);
	if (suffix === '.wav' || suffix === '.wave' || suffix === '.at3' || /^audio\/(?:wav|x-wav|wave|atrac3)$/u.test(mime)) {
		return inspectCodecWave(file, signal);
	}
	const opaque = (!suffix || suffix === '.bin') && (!mime || mime === 'application/octet-stream');
	if (!Object.hasOwn(LEGACY_AUDIO_IMPORT_FILE_TYPES, suffix) && !['.aac', '.dts', '.mp2', '.mp3'].includes(suffix)
		&& !opaque && !/^audio\/(?:aac|ac3|x-ac3|eac3|amr|amr-wb|vnd\.dts|vnd\.dolby\.mlp|mpeg|mp2|mp3|x-aea|x-oma)$/u.test(mime)) return null;
	const first = await readHeader(file, 0, 10, signal);
	if (amrStorageFormat(first)) return desktop ? null : 'amr';
	if (first[0] === 0x0b && first[1] === 0x77 && first.length >= 7) {
		const bitstreamVersion = first[5]! >>> 3;
		if (bitstreamVersion >= 11 && bitstreamVersion <= 16) return 'eac3';
		if (readAc3Syncframe(first)) return desktop ? null : 'ac3';
	}
	if (first[0] !== 0x64 && inspectDtsStorageFormat(first) === 'dts') {
		if (!desktop) return 'dts';
		// Keep the full external DTS-HD route for streams with extension data or
		// a different packing. The built-in provider only renders the DTS core.
		const { LEGACY_AUDIO_COPIED_INPUT_BYTES } = await import('./legacy-audio-codec.ts');
		if (first[0] !== 0x7f || file.size > LEGACY_AUDIO_COPIED_INPUT_BYTES) return null;
		return inspectDtsAudioSampleRate(await readHeader(file, 0, file.size, signal)) ? 'dts' : null;
	}
	if (first[4] === 0xf8 && first[5] === 0x72 && first[6] === 0x6f) {
		if (first[7] === 0xbb) return 'mlp';
		if (first[7] === 0xba) return 'truehd';
	}
	if (suffix === '.aea' || mime === 'audio/x-aea') return inspectAea(file, first, signal);
	if (['.aa3', '.oma', '.omg'].includes(suffix) || mime === 'audio/x-oma') return inspectOma(file, first, signal);
	const mpeg = inspectMpegHeader(await afterId3Tags(file, first, signal));
	// An opaque ADTS file retains the existing AAC/HE-AAC admission path.
	return opaque && mpeg === 'aac' ? null : mpeg;
}

function inspectMpegHeader(bytes: Uint8Array): LegacyAudioImportFormat | null {
	if (bytes.length < 4 || bytes[0] !== 0xff || (bytes[1]! & 0xe0) !== 0xe0) return null;
	const layer = bytes[1]! >> 1 & 3;
	if (layer === 0) {
		if (bytes.length < 7 || bytes[2]! >> 6 !== 1 || (bytes[2]! >> 2 & 15) > 12) return null;
		const frameBytes = ((bytes[3]! & 3) << 11) + (bytes[4]! << 3) + (bytes[5]! >> 5);
		return frameBytes > (bytes[1]! & 1 ? 7 : 9) ? 'aac' : null;
	}
	const version = bytes[1]! >> 3 & 3, bitrateIndex = bytes[2]! >> 4;
	if (version === 1 || (bytes[2]! >> 2 & 3) === 3 || bitrateIndex === 0 || bitrateIndex === 15 || (bytes[3]! & 3) === 2) return null;
	return layer === 3 || version !== 3 ? 'mpeg-audio' : null;
}

async function afterId3Tags(file: Blob, first: Uint8Array, signal?: AbortSignal): Promise<Uint8Array> {
	let offset = 0, bytes = first;
	for (let tags = 0; ascii(bytes, 0, 3) === 'ID3'; tags++) {
		if (tags >= 16) return new Uint8Array();
		const size = tagLength(bytes);
		if (size === null || offset + size >= file.size) return new Uint8Array();
		offset += size;
		bytes = await readHeader(file, offset, 10, signal);
	}
	return bytes;
}

function tagLength(bytes: Uint8Array): number | null {
	if (bytes.length !== 10 || bytes[3]! < 2 || bytes[3]! > 4 || bytes[4] === 255 || bytes.subarray(6).some(byte => byte > 127)) return null;
	return 10 + bytes.subarray(6).reduce((length, byte) => length * 128 + byte, 0)
		+ (bytes[3] === 4 && (bytes[5]! & 16) ? 10 : 0);
}

async function inspectAea(file: Blob, first: Uint8Array, signal?: AbortSignal): Promise<LegacyAudioImportFormat | null> {
	if (first.length < 4 || new DataView(first.buffer, first.byteOffset, first.byteLength).getUint32(0, true) !== 2048) return null;
	const channels = (await readHeader(file, 264, 1, signal))[0];
	return (channels === 1 || channels === 2) && file.size >= 2048 + channels * 212 ? 'atrac-aea' : null;
}

async function inspectOma(file: Blob, first: Uint8Array, signal?: AbortSignal): Promise<LegacyAudioImportFormat | null> {
	const offset = ascii(first, 0, 3) === 'ea3' ? tagLength(first) : 0;
	if (offset === null || offset + 96 >= file.size) return null;
	const header = await readHeader(file, offset, 33, signal);
	if (ascii(header, 0, 3) !== 'EA3' || header[4] !== 0 || header[5] !== 96 || header[6] !== 0xff
		|| (header[7] !== 0xff && header[7] !== 0x80) || (header[32] !== 0 && header[32] !== 1)) return null;
	return 'atrac-oma';
}

async function inspectCodecWave(file: Blob, signal?: AbortSignal): Promise<LegacyAudioImportFormat | null> {
	const header = await readHeader(file, 0, 12, signal);
	if (ascii(header, 0, 4) !== 'RIFF' || ascii(header, 8, 4) !== 'WAVE') return null;
	const end = Math.min(file.size, new DataView(header.buffer).getUint32(4, true) + 8);
	for (let offset = 12, chunks = 0; offset + 8 <= end && offset < WAVE_PROBE_END && chunks < 256; chunks++) {
		const chunk = await readHeader(file, offset, 8, signal);
		if (chunk.length !== 8) return null;
		const size = new DataView(chunk.buffer).getUint32(4, true);
		const next = offset + 8 + size + size % 2;
		if (next > end) return null;
		if (ascii(chunk, 0, 4) === 'fmt ') return inspectWaveFormat(await readHeader(file, offset + 8, Math.min(size, 40), signal));
		offset = next;
	}
	return null;
}

function inspectWaveFormat(bytes: Uint8Array): LegacyAudioImportFormat | null {
	if (bytes.length < 16) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const tag = view.getUint16(0, true);
	const channels = view.getUint16(2, true), rate = view.getUint32(4, true);
	if (channels < 1 || channels > 8 || rate < 8000 || rate > 192_000) return null;
	if (VOICE_WAVE_TAGS.has(tag)) return 'voice-wav';
	if (tag === 0x0270 || tag === 0xfffe && ATRAC3PLUS_WAVE_GUID.every((value, index) => bytes[24 + index] === value)) return 'atrac-wav';
	return null;
}

async function inspectWmaProfessional(file: Blob, signal?: AbortSignal): Promise<LegacyAudioImportFormat | null> {
	const { inspectWmaAsfHeader, wmaAsfHeaderByteLength } = await import('../wma/wma-asf.ts');
	try {
		const length = wmaAsfHeaderByteLength(await readHeader(file, 0, 30, signal));
		const header = inspectWmaAsfHeader(await readHeader(file, 0, length + 50, signal), file.size);
		return header.tag === 0x162 && header.streamCount === 1 ? 'wma-pro' : null;
	} catch {
		signal?.throwIfAborted();
		return null;
	}
}

async function readHeader(file: Blob, offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
	return new Uint8Array(await raceAbortableRead(() => file.slice(offset, offset + length).arrayBuffer(), signal));
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
	return String.fromCharCode(...bytes.subarray(offset, offset + length));
}
