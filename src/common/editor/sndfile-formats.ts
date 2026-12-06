/* SPDX-License-Identifier: AGPL-3.0-only */

// Format words from the sndfile.h shipped with the pinned libsndfile build.
const SAMPLE_FORMATS = {
	int8: 1, int16: 2, int24: 3, int32: 4, uint8: 5, float32: 6, float64: 7,
	ulaw: 0x10, alaw: 0x11, imaAdpcm: 0x12, msAdpcm: 0x13, gsm610: 0x20, vox: 0x21,
	nms16: 0x22, nms24: 0x23, nms32: 0x24, g721: 0x30, g72324: 0x31, g72340: 0x32,
	dwvw12: 0x40, dwvw16: 0x41, dwvw24: 0x42, dpcm8: 0x50, dpcm16: 0x51,
	alac16: 0x70, alac20: 0x71, alac24: 0x72, alac32: 0x73,
} as const;
export type SndfileSampleFormat = keyof typeof SAMPLE_FORMATS;
export type SndfileByteOrder = 'little' | 'big';

const integer = ['int8', 'int16', 'int24', 'int32'] as const;
const wave = ['uint8', 'int16', 'int24', 'int32', 'float32', 'float64', 'ulaw', 'alaw'] as const;
const speech = ['gsm610', 'nms16', 'nms24', 'nms32'] as const;
const delta = ['dwvw12', 'dwvw16', 'dwvw24'] as const;
const rawSamples = ['int8', ...wave, ...delta, ...speech, 'vox'] as const;
const appleLossless = ['alac16', 'alac20', 'alac24', 'alac32'] as const;

function descriptor<Id extends string>(
	id: Id, containerCode: number, label: string, extension: string, mimeType: string,
	maximumChannels: number, defaultSampleFormat: SndfileSampleFormat, sampleFormats: readonly SndfileSampleFormat[],
	fixedSampleRate?: number,
) {
	return {
		id, containerCode, backend: 'sndfile' as const, label, extension, mimeType,
		container: label, codec: 'libsndfile', lossless: null, maximumChannels,
		sampleFormats, defaults: { sampleFormat: defaultSampleFormat }, fixedSampleRate,
	} as const;
}

export const SNDFILE_EXPORT_FORMATS = {
	raw: descriptor('raw', 0x04, 'Raw (headerless)', 'raw', 'application/octet-stream', 32, 'int16', rawSamples),
	caf: descriptor('caf', 0x18, 'Core Audio Format (CAF)', 'caf', 'audio/x-caf', 32, 'int24',
		[...integer, 'float32', 'float64', 'ulaw', 'alaw', ...appleLossless]),
	'alac-m4a': { ...descriptor('alac-m4a', 0x18, 'Apple Lossless (ALAC / M4A)', 'm4a', 'audio/mp4', 8, 'alac24', appleLossless),
		container: 'M4A', codec: 'alac', lossless: true },
	au: descriptor('au', 0x03, 'Sun/NeXT AU', 'au', 'audio/basic', 32, 'int16',
		[...integer, 'float32', 'float64', 'ulaw', 'alaw', 'g721', 'g72324', 'g72340']),
	w64: descriptor('w64', 0x0b, 'Sony Wave64', 'w64', 'audio/x-wave64', 32, 'int24', [...wave, 'imaAdpcm', 'msAdpcm', 'gsm610']),
	rf64: descriptor('rf64', 0x22, 'RF64', 'rf64', 'audio/wav', 32, 'int24', wave),
	wavex: descriptor('wavex', 0x13, 'WAV (WAVEFORMATEXTENSIBLE)', 'wav', 'audio/wav', 32, 'int24', wave),
	'wav-legacy': descriptor('wav-legacy', 0x01, 'WAV (ADPCM and GSM)', 'wav', 'audio/wav', 2, 'imaAdpcm',
		['imaAdpcm', 'msAdpcm', 'gsm610', 'g721', 'nms16', 'nms24', 'nms32']),
	aifc: descriptor('aifc', 0x02, 'Compressed AIFF (AIFF-C)', 'aifc', 'audio/aiff', 32, 'float32',
		['uint8', 'float32', 'float64', 'ulaw', 'alaw', 'imaAdpcm', 'gsm610', 'dwvw16', 'dwvw24']),
	paf: descriptor('paf', 0x05, 'Ensoniq PARIS (PAF)', 'paf', 'audio/x-paris', 32, 'int16', ['int8', 'int16', 'int24']),
	svx: descriptor('svx', 0x06, 'Amiga IFF (SVX)', 'iff', 'audio/x-svx', 1, 'int16', ['int8', 'int16']),
	nist: descriptor('nist', 0x07, 'NIST Sphere', 'sph', 'audio/x-nist', 32, 'int16', [...integer, 'ulaw', 'alaw']),
	voc: descriptor('voc', 0x08, 'Creative Voice (VOC)', 'voc', 'audio/x-voc', 2, 'int16', ['uint8', 'int16', 'ulaw', 'alaw']),
	ircam: descriptor('ircam', 0x0a, 'IRCAM', 'sf', 'audio/x-ircam', 32, 'float32', ['int16', 'int32', 'ulaw', 'alaw', 'float32']),
	mat4: descriptor('mat4', 0x0c, 'MATLAB 4 / Octave', 'mat', 'application/x-matlab-data', 32, 'float32', ['int16', 'int32', 'float32', 'float64']),
	mat5: descriptor('mat5', 0x0d, 'MATLAB 5 / Octave', 'mat', 'application/x-matlab-data', 32, 'float32', ['uint8', 'int16', 'int32', 'float32', 'float64']),
	pvf: descriptor('pvf', 0x0e, 'Portable Voice Format (PVF)', 'pvf', 'audio/x-pvf', 32, 'int16', ['int8', 'int16', 'int32']),
	xi: descriptor('xi', 0x0f, 'FastTracker II Instrument (XI)', 'xi', 'audio/x-xi', 1, 'dpcm16', ['dpcm8', 'dpcm16'], 44_100),
	htk: descriptor('htk', 0x10, 'HTK', 'htk', 'audio/x-htk', 1, 'int16', ['int16']),
	sds: descriptor('sds', 0x11, 'MIDI Sample Dump (SDS)', 'sds', 'audio/x-midi-sample-dump', 1, 'int16', ['int8', 'int16', 'int24']),
	avr: descriptor('avr', 0x12, 'Audio Visual Research (AVR)', 'avr', 'audio/x-avr', 2, 'int16', ['uint8', 'int8', 'int16']),
	wve: descriptor('wve', 0x19, 'Psion WVE', 'wve', 'audio/x-wve', 1, 'alaw', ['alaw'], 8_000),
	mpc: descriptor('mpc', 0x21, 'Akai MPC2000', 'mpc', 'audio/x-mpc2k', 2, 'int16', ['int16']),
} as const;

export type SndfileExportFormat = keyof typeof SNDFILE_EXPORT_FORMATS;
export const SNDFILE_EXPORT_IDS = Object.keys(SNDFILE_EXPORT_FORMATS) as SndfileExportFormat[];
export const SNDFILE_RAW_SAMPLE_FORMATS = rawSamples;

export function isSndfileExportFormat(format: unknown): format is SndfileExportFormat {
	return typeof format === 'string' && Object.hasOwn(SNDFILE_EXPORT_FORMATS, format);
}

export function sndfileMaximumChannels(format: SndfileExportFormat, sampleFormat: string): number {
	if (sampleFormat === 'imaAdpcm' || sampleFormat === 'msAdpcm') return 2;
	if (sampleFormat.startsWith('alac')) return 8;
	if (sampleFormat.startsWith('dwvw') || sampleFormat.startsWith('g7') || sampleFormat.startsWith('nms')
		|| sampleFormat === 'vox' || sampleFormat === 'gsm610') return 1;
	return SNDFILE_EXPORT_FORMATS[format].maximumChannels;
}

export function sndfileFixedSampleRate(format: SndfileExportFormat, sampleFormat: string): number | undefined {
	if (sampleFormat === 'gsm610') return 8_000;
	return SNDFILE_EXPORT_FORMATS[format].fixedSampleRate;
}

export function sndfileMaximumSampleRate(format: SndfileExportFormat): number {
	return format === 'mpc' ? 65_535 : 384_000;
}

export function sndfileRepresentableRate(format: SndfileExportFormat, rate: number, sampleFormat: string, channels: number): number {
	const vocClock = sampleFormat === 'uint8' && format === 'voc' ? (channels === 1 ? 1_000_000 : 128_000_000) : 0;
	const clock = format === 'htk' ? 10_000_000 : format === 'sds' ? 1_000_000_000 : vocClock;
	const maximum = sndfileMaximumSampleRate(format);
	return clock ? Math.floor(clock / Math.max(Math.round(clock / rate), Math.ceil(clock / maximum))) : rate;
}

export function sndfileExportWord(format: SndfileExportFormat, sampleFormat: unknown, byteOrder?: unknown): number {
	const descriptor = SNDFILE_EXPORT_FORMATS[format];
	if (typeof sampleFormat !== 'string' || !descriptor.sampleFormats.includes(sampleFormat as SndfileSampleFormat)) {
		throw new RangeError(`${descriptor.label} does not support the ${String(sampleFormat)} sample format.`);
	}
	return (descriptor.containerCode << 16) | SAMPLE_FORMATS[sampleFormat as SndfileSampleFormat]
		| (format === 'raw' ? sndfileByteOrder(byteOrder) === 'little' ? 0x10000000 : 0x20000000 : 0);
}

export function sndfileByteOrder(value: unknown): SndfileByteOrder {
	if (value == null || value === 'little') return 'little';
	if (value === 'big') return 'big';
	throw new RangeError('Select little-endian or big-endian byte order.');
}
