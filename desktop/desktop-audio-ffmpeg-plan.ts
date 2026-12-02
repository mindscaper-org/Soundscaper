/* SPDX-License-Identifier: AGPL-3.0-only */

/** Capability preflight and fixed, pathless FFmpeg argv for the desktop audio contract. */

import {
	assertDesktopAudioCodecRequest,
	getDesktopAudioFormatDescriptor,
	type DesktopAudioCodecFormat,
	type DesktopAudioEncodeRequest,
	type DesktopAudioDecodeRequest,
	type DesktopAudioMp3EncodeSettings,
} from './desktop-audio-codec-operation-contract.ts';
import { inspectWmaAsfHeader } from '../src/common/editor/wma/wma-asf.ts';
import { isAmrFormat, type AmrFormat } from '../src/common/editor/amr/amr-profile.ts';
import { hasAdtsAudioSync, type DesktopAudioDecodeFormat } from './desktop-audio-decode-formats.ts';
import { desktopMatroskaAudioCapabilityDecoders, desktopMatroskaAudioProfile } from './desktop-matroska-audio-profile.ts';

export const DESKTOP_AUDIO_FFMPEG_INPUT_NAME = 'soundscaper-codec-input.media';
export const DESKTOP_AUDIO_FFMPEG_OUTPUT_BASENAME = 'soundscaper-codec-output';

export interface DesktopAudioFfmpegCapabilityTuple {
	readonly direction: 'decode' | 'encode';
	readonly demuxerAnyOf: readonly string[];
	readonly decoderAnyOf: readonly string[];
	readonly encoderAnyOf: readonly string[];
	readonly muxerAnyOf: readonly string[];
	readonly filterAllOf: readonly string[];
}

export interface DesktopAudioFfmpegCapabilitySets {
	readonly demuxers: readonly string[];
	readonly decoders: readonly string[];
	readonly encoders: readonly string[];
	readonly muxers: readonly string[];
	readonly filters: readonly string[];
}

export interface DesktopAudioFfmpegPlan {
	/** The main process reserves this basename inside a private per-operation directory. */
	readonly inputName: typeof DESKTOP_AUDIO_FFMPEG_INPUT_NAME;
	/** The main process derives this basename solely from the closed output format. */
	readonly outputName: string;
	/** Pass directly to spawn/execFile with shell disabled; never append renderer data. */
	readonly arguments: readonly string[];
}

interface DecodeFormatPlan {
	readonly demuxerAnyOf: readonly string[];
	readonly decoderAnyOf: readonly string[];
}

interface EncodeFormatPlan {
	readonly encoder: string;
	readonly muxer: string;
}

const DECODE_FORMATS: Readonly<Record<DesktopAudioDecodeFormat, Readonly<DecodeFormatPlan>>> = Object.freeze({
	ac3: decodeFormat([], []),
	dts: decodeFormat(['dts'], ['dca']),
	dtshd: decodeFormat(['dtshd'], ['dca']),
	'amr-nb': decodeFormat([], []),
	'amr-wb': decodeFormat([], []),
	flac: decodeFormat(['flac'], ['flac']),
	mp3: decodeFormat(['mp3'], ['mp3float']),
	'ogg-vorbis': decodeFormat(['ogg'], ['vorbis']),
	opus: decodeFormat(['ogg'], ['opus']),
	wavpack: decodeFormat(['wv'], ['wavpack']),
	mp2: decodeFormat(['mp3'], ['mp2float']),
	'aac-m4a': decodeFormat(['mov', 'm4a', 'mp4'], ['aac']),
	matroska: decodeFormat(['matroska'], []),
	'matroska-mp3': decodeFormat(['matroska'], ['mp3float']),
	wma: decodeFormat(['asf'], ['wmav2']),
	'wav-mulaw': decodeFormat(['wav'], ['pcm_mulaw']),
	'wav-alaw': decodeFormat(['wav'], ['pcm_alaw']),
});

const ENCODE_FORMATS: Readonly<Record<Exclude<DesktopAudioCodecFormat, 'ac3' | 'wma' | 'he-aac-m4a' | AmrFormat>, Readonly<EncodeFormatPlan>>> = Object.freeze({
	flac: Object.freeze({ encoder: 'flac', muxer: 'flac' }),
	mp3: Object.freeze({ encoder: 'libmp3lame', muxer: 'mp3' }),
	'ogg-vorbis': Object.freeze({ encoder: 'libvorbis', muxer: 'ogg' }),
	opus: Object.freeze({ encoder: 'libopus', muxer: 'opus' }),
	wavpack: Object.freeze({ encoder: 'wavpack', muxer: 'wv' }),
	mp2: Object.freeze({ encoder: 'mp2', muxer: 'mp2' }),
	'aac-m4a': Object.freeze({ encoder: 'aac', muxer: 'ipod' }),
});

const BASE_ARGUMENTS = Object.freeze([
	'-nostdin', '-hide_banner', '-loglevel', 'error', '-nostats', '-xerror', '-y',
] as const);
const AUDIO_MAP_ARGUMENTS = Object.freeze([
	'-map', '0:a:0', '-map_metadata', '-1', '-map_chapters', '-1', '-vn', '-sn', '-dn',
] as const);
const ADTS_DECODE = decodeFormat(['aac'], ['aac']);
const PCM_DEMUXERS = Object.freeze(['f32le']);
const PCM_DECODERS = Object.freeze(['pcm_f32le']);
const PCM_ENCODERS = Object.freeze(['pcm_f32le']);
const PCM_WAVE_MUXERS = Object.freeze(['wav']);
const PCM_CONVERSION_FILTERS = Object.freeze(['aresample']);

function compressedInputFormat(request: DesktopAudioDecodeRequest) {
	return request.format === 'aac-m4a' && hasAdtsAudioSync(request.input)
		? ADTS_DECODE : DECODE_FORMATS[request.format];
}

export function deriveDesktopAudioFfmpegCapabilityTuple(
	request: unknown, inspectWmaSource = false,
): Readonly<DesktopAudioFfmpegCapabilityTuple> {
	assertDesktopAudioCodecRequest(request);
	if (request.operation === 'audio-decode') {
		const format = compressedInputFormat(request);
		return Object.freeze({
			direction: 'decode', demuxerAnyOf: format.demuxerAnyOf,
			decoderAnyOf: request.format === 'matroska' ? desktopMatroskaAudioCapabilityDecoders(request.input)
				: request.format === 'wma' && inspectWmaSource && inspectWmaAsfHeader(request.input, request.input.byteLength).tag !== 0x161
					? Object.freeze([]) : format.decoderAnyOf,
			encoderAnyOf: PCM_ENCODERS,
			muxerAnyOf: PCM_WAVE_MUXERS,
			filterAllOf: format.decoderAnyOf[0] === 'dca' ? PCM_CONVERSION_FILTERS : Object.freeze([]),
		});
	}
	if (isAmrFormat(request.format)) throw new TypeError('AMR requires the bundled codec.');
	if (request.format === 'ac3') throw new TypeError('AC-3 requires the bundled codec.');
	if (request.format === 'he-aac-m4a') throw new TypeError('HE-AAC v1 requires the bundled codec.');
	const format = request.format === 'wma' ? undefined : ENCODE_FORMATS[request.format];
	return Object.freeze({
		direction: 'encode', demuxerAnyOf: PCM_DEMUXERS, decoderAnyOf: PCM_DECODERS,
		encoderAnyOf: Object.freeze(format ? [format.encoder] : []), muxerAnyOf: Object.freeze(format ? [format.muxer] : []),
		filterAllOf: PCM_CONVERSION_FILTERS,
	});
}

export function isDesktopAudioFfmpegCapabilityTupleSatisfied(
	tuple: DesktopAudioFfmpegCapabilityTuple,
	capabilities: DesktopAudioFfmpegCapabilitySets,
): boolean {
	const demuxers = new Set(capabilities.demuxers);
	const decoders = new Set(capabilities.decoders);
	const encoders = new Set(capabilities.encoders);
	const muxers = new Set(capabilities.muxers);
	const filters = new Set(capabilities.filters);
	return tuple.demuxerAnyOf.some((name) => demuxers.has(name))
		&& tuple.decoderAnyOf.some((name) => decoders.has(name))
		&& tuple.encoderAnyOf.some((name) => encoders.has(name))
		&& tuple.muxerAnyOf.some((name) => muxers.has(name))
		&& tuple.filterAllOf.every((name) => filters.has(name));
}

export function buildDesktopAudioFfmpegPlan(
	request: unknown,
): Readonly<DesktopAudioFfmpegPlan> {
	assertDesktopAudioCodecRequest(request);
	if (request.format === 'ac3') throw new TypeError('AC-3 requires the bundled codec.');
	if (request.format === 'he-aac-m4a') throw new TypeError('HE-AAC v1 requires the bundled codec.');
	if (request.operation === 'audio-encode' && request.format === 'wma') throw new TypeError('WMA export requires the built-in encoder.');
	if (isAmrFormat(request.format)) throw new TypeError('AMR requires the bundled codec.');
	if (request.format === 'dtshd') assertCompleteDtsHdContainer(request.input);
	const outputExtension = request.operation === 'audio-decode'
		? '.wav'
		: getDesktopAudioFormatDescriptor(request.format).fileExtension;
	const outputName = `${DESKTOP_AUDIO_FFMPEG_OUTPUT_BASENAME}${outputExtension}`;
	const inputFormat = request.operation === 'audio-decode'
		? compressedInputFormat(request).demuxerAnyOf[0]
		: 'f32le';
	if (inputFormat === undefined) throw new TypeError('The desktop audio FFmpeg input format is unavailable.');
	const matroska = request.operation === 'audio-decode' && request.format === 'matroska';
	const track = matroska ? desktopMatroskaAudioProfile(request.input) : null;
	if (matroska && !track) throw new TypeError('The Matroska file has no supported default audio track.');
	const inputDecoder = request.operation === 'audio-decode'
		? compressedInputFormat(request).decoderAnyOf[0]
		: null;
	if (request.operation === 'audio-decode' && !matroska && inputDecoder === undefined) {
		throw new TypeError('The desktop audio FFmpeg input decoder is unavailable.');
	}
	const outputFormat = request.operation === 'audio-decode'
		? 'wav'
		: ENCODE_FORMATS[request.format]!.muxer;
	const encoder = request.operation === 'audio-decode'
		? 'pcm_f32le'
		: ENCODE_FORMATS[request.format]!.encoder;
	const codecArguments = request.operation === 'audio-decode'
		? []
		: encodeSettingsArguments(request);
	const arguments_ = Object.freeze([
		...BASE_ARGUMENTS,
		'-protocol_whitelist', 'file',
		'-f', inputFormat,
		...(request.operation === 'audio-decode'
			? (matroska ? [] : ['-c:a', inputDecoder!])
			: ['-ar', String(request.sampleRate), '-ac', String(request.channelCount)]),
		...(inputDecoder === 'dca' ? ['-err_detect', 'explode'] : []),
		'-i', DESKTOP_AUDIO_FFMPEG_INPUT_NAME,
		...(track ? ['-map', `0:a:${track.stream}`, ...AUDIO_MAP_ARGUMENTS.slice(2)] : AUDIO_MAP_ARGUMENTS),
		...(request.operation === 'audio-encode'
			? ['-af', 'aresample', '-ar', String(request.sampleRate), '-ac', String(request.channelCount)]
			: []),
		'-c:a', encoder,
		...codecArguments,
		'-threads', '1',
		'-fs', String(request.maximumOutputBytes),
		'-f', outputFormat,
		outputName,
	]);
	return Object.freeze({
		inputName: DESKTOP_AUDIO_FFMPEG_INPUT_NAME, outputName, arguments: arguments_,
	});
}

function assertCompleteDtsHdContainer(input: Uint8Array): void {
	const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
	if (input.byteLength < 16 || view.getBigUint64(0) !== 0x4454534844484452n) {
		throw new TypeError('The DTS-HD file is missing its DTSHDHDR chunk.');
	}
	let streamCount = 0;
	for (let offset = 0; offset < input.byteLength;) {
		const remaining = input.byteLength - offset - 16;
		if (remaining < 4) throw new RangeError('The DTS-HD file has an incomplete chunk.');
		const size = view.getBigUint64(offset + 8);
		if (size < 4n || size > BigInt(remaining)) throw new RangeError('The DTS-HD chunk size is invalid.');
		if (view.getBigUint64(offset) === 0x5354524d44415441n) streamCount += 1; // STRMDATA
		offset += 16 + Number(size);
	}
	if (streamCount !== 1) throw new TypeError('The DTS-HD file must contain one STRMDATA chunk.');
}

function encodeSettingsArguments(request: DesktopAudioEncodeRequest): readonly string[] {
	switch (request.format) {
		case 'flac':
			return Object.freeze([
				'-sample_fmt', request.settings.bitDepth === 16 ? 's16' : 's32',
				...(request.settings.bitDepth === 24 ? ['-bits_per_raw_sample', '24'] : []),
				'-compression_level', String(request.settings.compressionLevel),
			]);
		case 'mp3':
			return mp3RateArguments(request.settings);
		case 'ogg-vorbis':
			return Object.freeze(['-q:a', String(request.settings.quality)]);
		case 'opus':
			return Object.freeze([
				'-b:a', `${String(request.settings.bitrateKbps)}k`,
				'-vbr', OPUS_VBR_MODE_ARGUMENTS[request.settings.vbrMode]!, '-application', 'audio',
			]);
		case 'wavpack':
			return Object.freeze(['-compression_level', String(request.settings.compressionLevel)]);
		case 'ac3':
		case 'amr-nb':
		case 'amr-wb':
		case 'mp2':
		case 'aac-m4a':
			return Object.freeze(['-b:a', `${String(request.settings.bitrateKbps)}k`]);
		case 'wma':
			throw new TypeError('WMA export requires the built-in encoder.');
		case 'he-aac-m4a':
			throw new TypeError('HE-AAC v1 requires the bundled codec.');
		default:
			return assertNever(request);
	}
}

function decodeFormat(
	demuxerAnyOf: readonly string[], decoderAnyOf: readonly string[],
): Readonly<DecodeFormatPlan> {
	return Object.freeze({
		demuxerAnyOf: Object.freeze([...demuxerAnyOf]),
		decoderAnyOf: Object.freeze([...decoderAnyOf]),
	});
}

function assertNever(value: never): never {
	throw new TypeError(`Unsupported desktop audio FFmpeg request: ${String(value)}`);
}

/**
 * FFmpeg spellings for Audacity's four MP3 bit-rate strategies, mirroring LAME's
 * own preset table so this tier and the bundled encoder agree: Excessive is
 * constant 320 kbps, and Extreme, Standard and Medium are V0, V2 and V4.
 */
/** FFmpeg's libopus spelling of Audacity's VBR Mode, in its own option order. */
const OPUS_VBR_MODE_ARGUMENTS: readonly string[] = Object.freeze(['off', 'on', 'constrained']);

const MP3_PRESET_ARGUMENTS: readonly (readonly string[])[] = Object.freeze([
	Object.freeze(['-b:a', '320k']), Object.freeze(['-q:a', '0']),
	Object.freeze(['-q:a', '2']), Object.freeze(['-q:a', '4']),
]);

function mp3RateArguments(settings: DesktopAudioMp3EncodeSettings): readonly string[] {
	const record = settings as Readonly<Record<string, number>>;
	if (Object.hasOwn(record, 'preset')) return MP3_PRESET_ARGUMENTS[record.preset!]!;
	if (Object.hasOwn(record, 'vbrQuality')) {
		return Object.freeze(['-q:a', String(record.vbrQuality)]);
	}
	if (Object.hasOwn(record, 'averageBitrateKbps')) {
		return Object.freeze(['-b:a', `${String(record.averageBitrateKbps)}k`, '-abr', '1']);
	}
	return Object.freeze(['-b:a', `${String(record.bitrateKbps)}k`]);
}
