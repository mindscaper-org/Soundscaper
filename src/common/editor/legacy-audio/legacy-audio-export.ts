/* SPDX-License-Identifier: AGPL-3.0-only */

import { legacyAudioExportProfile, validateLegacyAudioExportProfile, type LegacyAudioExportFormat } from './legacy-audio-profile.ts';
import { APE_EXPORT_PROFILE, validateApeExportGeometry } from '../ape/ape-export-profile.ts';

export const LEGACY_AUDIO_FILE_FORMATS = Object.freeze([
	'eac3', 'mlp', 'truehd', 'dts', 'aptx', 'aptx-hd', 'g722', 'g723-1', 'g726', 'g726le', 'aac-adts', 'g711-alaw', 'g711-mulaw', 'mp2-lsf', 'ape',
] as const satisfies readonly (LegacyAudioExportFormat | 'aac-adts' | 'mp2-lsf' | 'ape')[]);

export type LegacyAudioFileFormat = typeof LEGACY_AUDIO_FILE_FORMATS[number];
const MPEG2_LAYER2_RATES = Object.freeze([16_000, 22_050, 24_000]);

export function isLegacyAudioFileFormat(format: string): format is LegacyAudioFileFormat {
	return (LEGACY_AUDIO_FILE_FORMATS as readonly string[]).includes(format);
}

export const LEGACY_AUDIO_EXPORT_FORMATS = Object.freeze({
	eac3: descriptor('eac3', 'E-AC-3 (Dolby Digital Plus)', 'legacyAudioEac3', 'eac3', 'audio/eac3', 'eac3'),
	mlp: descriptor('mlp', 'Meridian Lossless Packing', null, 'mlp', 'audio/x-mlp', 'mlp', true),
	truehd: descriptor('truehd', 'Dolby TrueHD', null, 'thd', 'audio/true-hd', 'truehd', true),
	dts: descriptor('dts', 'DTS Core', 'legacyAudioDts', 'dts', 'audio/vnd.dts', 'dca'),
	aptx: descriptor('aptx', 'aptX Classic', 'legacyAudioAptx', 'aptx', 'audio/aptx', 'aptx'),
	'aptx-hd': descriptor('aptx-hd', 'aptX HD', null, 'aptxhd', 'audio/aptx-hd', 'aptx_hd'),
	g722: descriptor('g722', 'G.722', null, 'g722', 'audio/G722', 'adpcm_g722'),
	'g723-1': descriptor('g723-1', 'G.723.1', null, 'g723', 'audio/G723', 'g723_1'),
	g726: descriptor('g726', 'G.726 (big-endian)', 'legacyAudioG726', 'g726', 'audio/G726-32', 'adpcm_g726'),
	g726le: descriptor('g726le', 'G.726 (little-endian)', 'legacyAudioG726Le', 'g726le', 'audio/AAL2-G726-32', 'adpcm_g726le'),
	'aac-adts': descriptor('aac-adts', 'AAC-LC / ADTS', null, 'aac', 'audio/aac', 'aac', false, 128),
	'g711-alaw': descriptor('g711-alaw', 'G.711 A-law (WAV)', null, 'wav', 'audio/wav', 'pcm_alaw'),
	'g711-mulaw': descriptor('g711-mulaw', 'G.711 μ-law (WAV)', null, 'wav', 'audio/wav', 'pcm_mulaw'),
	'mp2-lsf': descriptor('mp2-lsf', 'MP2 (MPEG-2)', null, 'mp2', 'audio/mpeg', 'mp2', false, 96),
	ape: descriptor('ape', 'Monkey’s Audio (APE)', null, 'ape', 'audio/ape', 'ape', true),
} satisfies Record<LegacyAudioFileFormat, ReturnType<typeof descriptor>>);

function descriptor(id: LegacyAudioFileFormat, label: string, labelKey: string | null, extension: string, mimeType: string, codec: string, lossless = false, bitRate?: number) {
	return Object.freeze({
		id, label, ...(labelKey ? { labelKey } : {}), extension, mimeType, codec, lossless,
		backend: 'ffmpeg' as const, bundled: true,
		container: id === 'ape' ? 'APE' : extension === 'wav' ? 'WAV' : id === 'aac-adts' ? 'ADTS' : id === 'mp2-lsf' ? 'MPEG audio' : 'Raw audio',
		sampleFormats: Object.freeze([]),
		maximumChannels: Math.max(...legacyAudioFileProfile(id).channelCounts),
		defaults: Object.freeze(bitRate === undefined ? {} : { bitRate }),
	});
}

export function legacyAudioFileEncoderFormat(format: Exclude<LegacyAudioFileFormat, 'ape'>): LegacyAudioExportFormat {
	if (format === 'aac-adts') return 'aac';
	return format === 'mp2-lsf' ? 'mp2' : format;
}

export function legacyAudioFileProfile(format: LegacyAudioFileFormat) {
	if (format === 'ape') return APE_EXPORT_PROFILE;
	const profile = legacyAudioExportProfile(legacyAudioFileEncoderFormat(format));
	return format === 'mp2-lsf' ? { ...profile, sampleRates: MPEG2_LAYER2_RATES } : profile;
}

export function legacyAudioFileDefaultRate(format: LegacyAudioFileFormat, preferredRate: number): number {
	const { sampleRates } = legacyAudioFileProfile(format);
	return sampleRates.reduce((nearest, rate) => Math.abs(rate - preferredRate) < Math.abs(nearest - preferredRate) ? rate : nearest);
}

/** Unspecified channel mappings preserve an admitted layout and fold other layouts into the codec default. */
export function legacyAudioFileDefaultMapping(format: LegacyAudioFileFormat, channelCount: number): 'preserve' | 'stereo' | 'mono' {
	const { channelCounts } = legacyAudioFileProfile(format);
	if (channelCounts.includes(channelCount)) return 'preserve';
	return channelCounts.includes(2) ? 'stereo' : 'mono';
}

export function normalizeLegacyAudioFileBitrate(
	format: LegacyAudioFileFormat,
	sampleRate: number,
	channelCount: number,
	requested?: unknown,
): number {
	if (format === 'ape') {
		validateApeExportGeometry(sampleRate, channelCount);
		return 0;
	}
	const profile = legacyAudioFileProfile(format);
	if (!profile.sampleRates.includes(sampleRate)) throw new RangeError('The built-in audio encoder does not support this sample rate.');
	const bitrate = Number(requested ?? LEGACY_AUDIO_EXPORT_FORMATS[format].defaults.bitRate ?? profile.bitrateKbps(channelCount, sampleRate)[0] ?? 0);
	validateLegacyAudioExportProfile(legacyAudioFileEncoderFormat(format), sampleRate, channelCount, bitrate);
	return bitrate;
}
