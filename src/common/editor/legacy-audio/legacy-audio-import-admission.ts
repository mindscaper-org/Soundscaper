/* SPDX-License-Identifier: AGPL-3.0-only */
import { raceAbortableRead } from '../../foundation/abort-race.ts';
import { readAc3Syncframe } from '../ac3/ac3-syncframes.ts';
import { amrStorageFormat, amrStorageFrameBytes } from '../amr/amr-storage.ts';
import { PCM_WORKER_COPIED_INPUT_LIMIT_BYTES } from '../audio-import/pcm-worker-input.ts';
import { DTS_CORE_HEADER_BYTES, inspectDtsStorageFormat, readDtsCoreFrameHeader } from '../dts-audio-sample-rate.ts';
import { LEGACY_AUDIO_IMPORT_FILE_TYPES } from '../import-file-extensions.ts';
import { isWmaImportCandidate } from '../streamed-audio-import-file.ts';
import { isMusepackHeader } from '../musepack/musepack-profile.ts';
import type { LegacyAudioImportFormat } from './legacy-audio-profile.ts';

export type BuiltInAudioImportFormat = LegacyAudioImportFormat | 'musepack';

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
const MPEG_RATES = [44_100, 48_000, 32_000];
const MPEG_LAYER_I_BITRATES = [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448];
const MPEG_LOW_LAYER_I_BITRATES = [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256];
const MPEG_LOW_LAYER_II_III_BITRATES = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

interface FrameHeader {
	readonly format: 'aac' | 'mpeg-audio';
	readonly byteLength: number;
	readonly identity: number;
}

/** Identify closed decoder profiles without reading compressed packets or opening the codec. */
export async function inspectLegacyAudioImportFormat(file: Blob, options: Readonly<{
	readonly desktop?: boolean;
	readonly signal?: AbortSignal;
}> = {}): Promise<BuiltInAudioImportFormat | null> {
	const { desktop, signal } = options;
	signal?.throwIfAborted();
	if (!(file instanceof Blob) || file.size < 1) return null;
	const name = 'name' in file && typeof file.name === 'string' ? file.name.toLowerCase() : '';
	const suffix = /\.[\w+-]+$/u.exec(name)?.[0] ?? '';
	const mime = file.type.split(';', 1)[0]?.trim().toLowerCase() ?? '';
	const opaqueName = !suffix || suffix === '.bin';
	const rawFormat = RAW_FORMATS.get(suffix) ?? (opaqueName ? FORMATS_BY_MIME.get(mime) : undefined);
	if (rawFormat) return rawFormat;
	if (isWmaImportCandidate(file)) return inspectWmaProfessional(file, signal);
	if (suffix === '.wav' || suffix === '.wave' || suffix === '.at3' || /^audio\/(?:wav|x-wav|wave|atrac3)$/u.test(mime)) {
		return inspectCodecWave(file, signal);
	}
	const opaque = opaqueName && (!mime || mime === 'application/octet-stream');
	// Musepack and Akai MPC2000 share .mpc. Admission below uses the file bytes.
	if (!Object.hasOwn(LEGACY_AUDIO_IMPORT_FILE_TYPES, suffix) && !['.aac', '.dts', '.mp2', '.mp3', '.mpc'].includes(suffix)
		&& !opaque && !/^audio\/(?:aac|ac3|x-ac3|eac3|amr|amr-wb|vnd\.dts|vnd\.dolby\.mlp|(?:x-)?musepack|mpeg|mp2|mp3|x-aea|x-oma)$/u.test(mime)) return null;
	const first = await readHeader(file, 0, 10, signal);
	if (isMusepackHeader(first)) return 'musepack';
	if (opaque && ascii(first, 0, 4) === 'RIFF') return inspectCodecWave(file, signal);
	const amr = amrStorageFormat(first);
	if (amr) {
		const offset = amr === 'amr-nb' ? 6 : 9;
		const header = first[offset];
		const size = header === undefined || (header & 0x83) !== 0 ? 0 : amrStorageFrameBytes(amr, (header >> 3) & 15);
		return !desktop && size > 0 && offset + size <= file.size ? 'amr' : null;
	}
	if (first[0] === 0x0b && first[1] === 0x77 && first.length >= 7) {
		const bitstreamVersion = first[5]! >>> 3;
		if (bitstreamVersion >= 11 && bitstreamVersion <= 16) return inspectEac3Frame(first, file.size) ? 'eac3' : null;
		const ac3 = readAc3Syncframe(first);
		return !desktop && ac3 && ac3.byteLength <= file.size ? 'ac3' : null;
	}
	if (first[0] !== 0x64 && inspectDtsStorageFormat(first) === 'dts') {
		if (!desktop) return 'dts';
		// Keep the full external DTS-HD route for streams with extension data or
		// 14-bit packing. The built-in provider only renders the proved 16-bit core.
		if (first[0] !== 0x7f && first[0] !== 0xfe || file.size > PCM_WORKER_COPIED_INPUT_LIMIT_BYTES) return null;
		return await provesDtsCore(file, first[0] === 0xfe, signal) ? 'dts' : null;
	}
	if (first[4] === 0xf8 && first[5] === 0x72 && first[6] === 0x6f) {
		if (first[7] === 0xbb) return 'mlp';
		if (first[7] === 0xba) return 'truehd';
	}
	if (suffix === '.aea' || mime === 'audio/x-aea') return inspectAea(file, first, signal);
	if (['.aa3', '.oma', '.omg'].includes(suffix) || mime === 'audio/x-oma') return inspectOma(file, first, signal);
	const start = await afterId3Tags(file, first, signal);
	if (!start) return null;
	if (isMusepackHeader(start.bytes)) return 'musepack';
	const frame = inspectMpegHeader(start.bytes);
	// An opaque ADTS file retains the existing AAC/HE-AAC admission path.
	if (!frame || opaque && frame.format === 'aac') return null;
	const next = start.offset + frame.byteLength;
	if (next > file.size) return null;
	if (frame.format === 'mpeg-audio' && next < file.size) {
		const bytes = await readHeader(file, next, 10, signal);
		const second = inspectMpegHeader(bytes);
		if (second) {
			if (second.identity !== frame.identity || next + second.byteLength > file.size) return null;
		} else if (!['TAG', 'ID3', 'APE'].includes(ascii(bytes, 0, 3))) return null;
	}
	return frame.format;
}

function inspectEac3Frame(bytes: Uint8Array, fileBytes: number): boolean {
	const streamType = bytes[2]! >>> 6;
	const byteLength = 2 * ((((bytes[2]! & 7) << 8) | bytes[3]!) + 1);
	return streamType < 3 && (bytes[4]! >>> 4) !== 15 && byteLength >= 7 && byteLength <= fileBytes;
}

async function provesDtsCore(file: Blob, littleEndian: boolean, signal?: AbortSignal): Promise<boolean> {
	let window = new Uint8Array(), start = 0, offset = 0, rate: number | undefined;
	while (offset + DTS_CORE_HEADER_BYTES <= file.size) {
		if (offset - start + DTS_CORE_HEADER_BYTES > window.byteLength) {
			start = offset;
			window = await readHeader(file, offset, 256 * 1024, signal);
		}
		const frame = readDtsCoreFrameHeader(window, offset - start, littleEndian);
		if (!frame || rate !== undefined && frame.sampleRate !== rate || frame.byteLength > file.size - offset) return false;
		rate = frame.sampleRate;
		offset += frame.byteLength;
	}
	return offset === file.size;
}

function inspectMpegHeader(bytes: Uint8Array): FrameHeader | null {
	if (bytes.length < 4 || bytes[0] !== 0xff || (bytes[1]! & 0xe0) !== 0xe0) return null;
	const layer = bytes[1]! >> 1 & 3;
	if (layer === 0) {
		if (bytes.length < 7 || (bytes[1]! & 0xf6) !== 0xf0 || bytes[2]! >> 6 !== 1 || (bytes[2]! >> 2 & 15) > 12) return null;
		const frameBytes = ((bytes[3]! & 3) << 11) + (bytes[4]! << 3) + (bytes[5]! >> 5);
		return frameBytes > (bytes[1]! & 1 ? 7 : 9) ? { format: 'aac', byteLength: frameBytes, identity: 0 } : null;
	}
	const version = bytes[1]! >> 3 & 3, bitrateIndex = bytes[2]! >> 4, rateIndex = bytes[2]! >> 2 & 3;
	if (version === 1 || rateIndex === 3 || bitrateIndex === 0 || bitrateIndex === 15 || (bytes[3]! & 3) === 2
		|| version === 3 && layer !== 3) return null;
	const rate = MPEG_RATES[rateIndex]! / (version === 3 ? 1 : version === 2 ? 2 : 4);
	const bitrates = layer === 3 ? version === 3 ? MPEG_LAYER_I_BITRATES : MPEG_LOW_LAYER_I_BITRATES : MPEG_LOW_LAYER_II_III_BITRATES;
	const coefficient = layer === 3 ? 12_000 : layer === 2 ? 144_000 : 72_000;
	const bytesWithoutPadding = Math.floor(coefficient * bitrates[bitrateIndex]! / rate);
	const byteLength = (bytesWithoutPadding + (bytes[2]! >> 1 & 1)) * (layer === 3 ? 4 : 1);
	const identity = (version << 5) | (layer << 3) | (rateIndex << 1) | Number(bytes[3]! >> 6 === 3);
	return { format: 'mpeg-audio', byteLength, identity };
}

async function afterId3Tags(file: Blob, first: Uint8Array, signal?: AbortSignal): Promise<{ offset: number; bytes: Uint8Array } | null> {
	let offset = 0, bytes = first;
	for (let tags = 0; ascii(bytes, 0, 3) === 'ID3'; tags++) {
		if (tags >= 16) return null;
		const size = tagLength(bytes);
		if (size === null || offset + size >= file.size) return null;
		offset += size;
		if (bytes[3] === 4 && (bytes[5]! & 16)) {
			const footer = await readHeader(file, offset - 10, 10, signal);
			if (ascii(footer, 0, 3) !== '3DI' || footer.subarray(3).some((byte, index) => byte !== bytes[index + 3])) return null;
		}
		bytes = await readHeader(file, offset, 10, signal);
	}
	return { offset, bytes };
}

function tagLength(bytes: Uint8Array): number | null {
	const version = bytes[3], supportedFlags = version === 2 ? 0xc0 : version === 3 ? 0xe0 : version === 4 ? 0xf0 : 0;
	if (bytes.length !== 10 || !supportedFlags || (bytes[5]! & ~supportedFlags) || bytes[4] === 255 || bytes.subarray(6).some(byte => byte > 127)) return null;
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
	const prefix = await readHeader(file, 0, 30, signal);
	let length: number;
	try { length = wmaAsfHeaderByteLength(prefix); }
	catch { return null; }
	const bytes = await readHeader(file, 0, length + 50, signal);
	try {
		const header = inspectWmaAsfHeader(bytes, file.size);
		return header.tag === 0x162 && header.streamCount === 1 ? 'wma-pro' : null;
	} catch { return null; }
}

async function readHeader(file: Blob, offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
	const count = Math.min(length, Math.max(0, file.size - offset));
	const bytes = await raceAbortableRead(() => file.slice(offset, offset + count).arrayBuffer(), signal);
	if (bytes.byteLength !== count) throw new RangeError('The selected audio source returned an incomplete header.');
	return new Uint8Array(bytes);
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
	return String.fromCharCode(...bytes.subarray(offset, offset + length));
}
