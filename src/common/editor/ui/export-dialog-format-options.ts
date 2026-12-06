/* SPDX-License-Identifier: AGPL-3.0-only */

import { isBrowserAudioExportFormat, isBrowserAudioFileFormat } from '../browser-audio-export-capabilities.ts';
import { EXPORT_FORMAT_TOOLTIP_COPY } from '../../i18n/export-format-tooltip-copy.ts';
import type { G711WaveFormat } from '../legacy-audio/legacy-audio-profile.ts';
import { SD2_EXPORT_PROFILE } from '../sd2-export-profile.ts';
import { MEDIA_EXPORT_FORMATS } from '../media-export.js';
import { isSndfileExportFormat, SNDFILE_EXPORT_IDS } from '../sndfile-formats.ts';
import { sndfileSampleFormatLabel } from './sndfile-sample-format-label.ts';
import { exportDialogDefaultSampleFormat, exportDialogSampleFormats, normalizeExportDialogAudioSettings } from './export-dialog-audio-codec-options.ts';
type AudioDescriptor = Readonly<{
	id: string;
	backend: string;
	label: string;
	labelKey?: string;
	lossless?: boolean | null;
}>;
type SampleFormatCopy = Readonly<{
	sampleFormatFloat32: string;
	sampleFormatFloat64: string;
	sampleFormatPcm: string;
	sampleFormatPcmUnsigned8: string;
	sampleFormatAlaw: string;
	sampleFormatMulaw: string;
}>;

export const UNCOMPRESSED_AUDIO_FORMAT = 'uncompressed-audio';
export const OTHER_SNDFILE_FORMAT = 'other-audio-formats';
const UNCOMPRESSED_AUDIO_HEADERS = ['wav', 'bwf', 'bw64', 'aiff', 'sd2'] as const;
const COMMON_AUDIO_FORMATS: readonly string[] = ['wav', 'mp3', 'flac', 'opus'];
const AUDIO_FORMAT_LABEL_KEYS: Readonly<Record<string, string>> = {
	raw: 'exportFormatRaw', 'alac-m4a': 'exportFormatAlac',
	bwf: 'broadcastWav', wma: 'exportFormatWma', 'aac-m4a': 'exportFormatAac', g722: 'exportFormatTelephony',
	mlp: 'exportFormatMlp', truehd: 'exportFormatTrueHd', 'aptx-hd': 'exportFormatAptxHd', 'amr-nb': 'exportFormatAmr',
};
const CODEC_MODE_GROUPS = [
	{ format: 'mp2', labelKey: 'exportMpegVersion', modes: { mp2: 'exportMpeg1', 'mp2-lsf': 'exportMpeg2' } },
	{ format: 'aac-m4a', labelKey: 'exportAacMode', modes: {
		'aac-m4a': 'exportAacLcM4a', 'aac-adts': 'exportAacLcAdts', 'he-aac-m4a': 'heAacM4a',
	} },
	{ format: 'amr-nb', labelKey: 'exportAmrMode', modes: { 'amr-nb': 'exportAmrNarrowband', 'amr-wb': 'exportAmrWideband' } },
	{ format: 'g722', labelKey: 'exportTelephonyCodec', modes: {
		'g711-alaw': 'sampleFormatAlaw', 'g711-mulaw': 'sampleFormatMulaw', g722: 'exportFormatG722',
		'g723-1': 'exportFormatG723', g726: 'legacyAudioG726', g726le: 'legacyAudioG726Le',
	} },
] as const;
const WAVE_ENCODING_LABEL_KEYS = {
	'g711-alaw': 'sampleFormatAlaw',
	'g711-mulaw': 'sampleFormatMulaw',
} as const satisfies Readonly<Record<G711WaveFormat, keyof SampleFormatCopy>>;
const PCM_SAMPLE_FORMAT_LABEL_KEYS: Readonly<Record<string, keyof SampleFormatCopy>> = {
	uint8: 'sampleFormatPcmUnsigned8', float32: 'sampleFormatFloat32', float64: 'sampleFormatFloat64',
};

export function exportDialogFormatTooltip(format: string, descriptions = EXPORT_FORMAT_TOOLTIP_COPY) {
	const id = `export-format-${format}`;
	return { id, description: descriptions[id] };
}

export function exportDialogAudioFormatOptions(copy: Readonly<Record<string, string>>, desktop: boolean, descriptions = EXPORT_FORMAT_TOOLTIP_COPY) {
	const audio: readonly AudioDescriptor[] = Object.values(MEDIA_EXPORT_FORMATS);
	const visible = audio.filter(descriptor => descriptor.id !== 'custom-ffmpeg'
		&& (descriptor.id === 'wav' || descriptor.id === 'au' || exportDialogFormatValue(descriptor.id) === descriptor.id)
		&& (desktop || isBrowserAudioExportFormat(descriptor)));
	const remaining = visible.filter(descriptor => !COMMON_AUDIO_FORMATS.includes(descriptor.id));
	return [
		COMMON_AUDIO_FORMATS.flatMap(id => visible.filter(descriptor => descriptor.id === id)),
		remaining.filter(descriptor => descriptor.lossless),
		remaining.filter(descriptor => !descriptor.lossless),
	].filter(group => group.length > 0).flatMap((group, index) => [
		...(index > 0 ? [{ value: `audio-format-divider-${index}`, label: '', disabled: true }] : []),
		...group.map(descriptor => descriptor.id === 'wav' ? {
			value: UNCOMPRESSED_AUDIO_FORMAT,
			label: copy.exportFormatUncompressed ?? 'Uncompressed audio',
			tooltip: exportDialogFormatTooltip(UNCOMPRESSED_AUDIO_FORMAT, descriptions),
		} : descriptor.id === 'au' ? {
			value: OTHER_SNDFILE_FORMAT,
			label: copy.exportFormatOtherAudio ?? 'Other audio formats',
			tooltip: exportDialogFormatTooltip(OTHER_SNDFILE_FORMAT, descriptions),
		} : audioFormatOption(descriptor, copy, descriptions)),
	]);
}

function audioFormatOption(descriptor: AudioDescriptor, copy: Readonly<Record<string, string>>, descriptions: Readonly<Record<string, string>>) {
	const labelKey = AUDIO_FORMAT_LABEL_KEYS[descriptor.id] ?? descriptor.labelKey;
	return { value: descriptor.id, label: (labelKey ? copy[labelKey] : undefined) ?? descriptor.label,
		tooltip: exportDialogFormatTooltip(descriptor.id, descriptions) };
}

export function exportDialogInitialFormat(format: string): string {
	if (format === UNCOMPRESSED_AUDIO_FORMAT) return 'wav';
	return format === OTHER_SNDFILE_FORMAT ? 'au' : format;
}

export function exportDialogAudioFormatDescriptor(format: string) {
	return format === 'sd2' ? SD2_EXPORT_PROFILE : MEDIA_EXPORT_FORMATS[format as keyof typeof MEDIA_EXPORT_FORMATS];
}

export function exportDialogAudioHeaderOptions(copy: Readonly<Record<string, string>>, desktop: boolean, descriptions = EXPORT_FORMAT_TOOLTIP_COPY) {
	return UNCOMPRESSED_AUDIO_HEADERS.map(exportDialogAudioFormatDescriptor)
		.filter(descriptor => desktop || isBrowserAudioExportFormat(descriptor))
		.map(descriptor => audioFormatOption(descriptor, copy, descriptions));
}

export function exportDialogAudioHeader(format: string): string {
	return isWaveEncoding(format) ? 'wav' : format;
}

function isWaveEncoding(format: string): format is G711WaveFormat {
	return Object.hasOwn(WAVE_ENCODING_LABEL_KEYS, format);
}

function codecModeGroup(format: string, telephonyG711: boolean) {
	if (isWaveEncoding(format) && !telephonyG711) return undefined;
	return CODEC_MODE_GROUPS.find(group => Object.hasOwn(group.modes, format));
}

/** Use one format row for each group while retaining the encoding's export and preset ID. */
export function exportDialogFormatValue(format: string, telephonyG711 = false): string {
	if (isOtherSndfileFormat(format)) return OTHER_SNDFILE_FORMAT;
	const header = exportDialogAudioHeader(format);
	const uncompressed = UNCOMPRESSED_AUDIO_HEADERS.some(value => value === header);
	return codecModeGroup(format, telephonyG711)?.format ?? (uncompressed ? UNCOMPRESSED_AUDIO_FORMAT : format);
}

export function exportDialogCodecMode(format: string, desktop: boolean, copy: Readonly<Record<string, string>>, telephonyG711 = false) {
	if (isOtherSndfileFormat(format)) {
		return { label: copy.exportAudioFileType ?? 'File type', options: SNDFILE_EXPORT_IDS
			.filter(isOtherSndfileFormat).map(value => ({ value, label: MEDIA_EXPORT_FORMATS[value].label })) };
	}
	const group = codecModeGroup(format, telephonyG711);
	if (!group) return null;
	return {
		label: copy[group.labelKey],
		// A desktop preset opened on the web still shows the encoding it requests.
		options: Object.entries(group.modes)
			.filter(([value]) => desktop || value === format || isBrowserAudioFileFormat(value))
			.map(([value, key]) => ({ value, label: copy[key] })),
	};
}

function isOtherSndfileFormat(format: string): boolean {
	return format !== 'raw' && format !== 'caf' && format !== 'alac-m4a' && isSndfileExportFormat(format);
}

export function exportDialogSampleFormatOptions(format: string, desktop: boolean, copy: SampleFormatCopy) {
	return [
		...exportDialogSampleFormats(format, desktop).map(value => {
			const labelKey = PCM_SAMPLE_FORMAT_LABEL_KEYS[value];
			return { value, label: labelKey ? copy[labelKey] : sndfileSampleFormatLabel(value, copy) ?? copy.sampleFormatPcm.replace('{bits}', value.slice(3)) };
		}),
		...(format === 'wav' ? Object.entries(WAVE_ENCODING_LABEL_KEYS).map(([value, key]) => ({ value, label: copy[key] })) : []),
	];
}

export function exportDialogSampleFormatForHeader(format: string, current: Readonly<Record<string, unknown>>, desktop: boolean): string {
	const { sampleFormat } = current;
	if (typeof current.format === 'string' && typeof sampleFormat === 'string'
		&& exportDialogFormatValue(current.format) === UNCOMPRESSED_AUDIO_FORMAT
		&& exportDialogFormatValue(format) === UNCOMPRESSED_AUDIO_FORMAT
		&& exportDialogSampleFormats(format, desktop).includes(sampleFormat)) return sampleFormat;
	return exportDialogDefaultSampleFormat(format, desktop, sampleFormat);
}

export function restoreExportDialogWavePcm<Settings extends Readonly<Record<string, unknown>>>(settings: Settings, format: string): Settings {
	const saved = settings.wavePcmSettings;
	if (typeof settings.format !== 'string' || !isWaveEncoding(settings.format) || isWaveEncoding(format)
		|| !saved || typeof saved !== 'object') return settings;
	return { ...settings, ...saved, wavePcmSettings: null };
}

export function changeExportDialogSampleFormat(
	settings: Readonly<Record<string, unknown>>,
	sampleFormat: string,
	desktop: boolean,
	inputChannelCount: number,
) {
	const format = String(settings.format);
	if (format !== 'wav' && !isWaveEncoding(format)) return { ...settings, sampleFormat };
	if (!isWaveEncoding(sampleFormat)) {
		return normalizeExportDialogAudioSettings({
			...restoreExportDialogWavePcm(settings, 'wav'), format: 'wav', sampleFormat, telephonyG711: false,
		}, desktop, inputChannelCount);
	}
	const { sampleRate, channelMapping, channelMatrix, dither, binaural, earLayout } = settings;
	const wavePcmSettings = format === 'wav'
		? { sampleRate, channelMapping, channelMatrix, dither, binaural, earLayout, sampleFormat: settings.sampleFormat }
		: settings.wavePcmSettings;
	return normalizeExportDialogAudioSettings({
		...settings, format: sampleFormat, wavePcmSettings, telephonyG711: false,
	}, desktop, inputChannelCount);
}
