/* SPDX-License-Identifier: AGPL-3.0-only */

import { isBrowserAudioExportFormat, isBrowserAudioFileFormat } from '../browser-audio-export-capabilities.ts';
import type { G711WaveFormat } from '../legacy-audio/legacy-audio-profile.ts';
import { MEDIA_EXPORT_FORMATS } from '../media-export.js';
import { exportDialogSampleFormats, normalizeExportDialogAudioSettings } from './export-dialog-audio-codec-options.ts';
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

const COMMON_AUDIO_FORMATS: readonly string[] = ['wav', 'mp3', 'flac', 'opus'];
const AUDIO_FORMAT_LABEL_KEYS: Readonly<Record<string, string>> = {
	bwf: 'broadcastWav', wma: 'wmaStandard', 'aac-m4a': 'exportFormatAac',
};
const CODEC_MODE_GROUPS = [
	{ format: 'mp2', labelKey: 'exportMpegVersion', modes: { mp2: 'exportMpeg1', 'mp2-lsf': 'exportMpeg2' } },
	{ format: 'aac-m4a', labelKey: 'exportAacMode', modes: {
		'aac-m4a': 'exportAacLcM4a', 'aac-adts': 'exportAacLcAdts', 'he-aac-m4a': 'heAacM4a',
	} },
] as const;
const WAVE_ENCODING_LABEL_KEYS = {
	'g711-alaw': 'sampleFormatAlaw',
	'g711-mulaw': 'sampleFormatMulaw',
} as const satisfies Readonly<Record<G711WaveFormat, keyof SampleFormatCopy>>;
const PCM_SAMPLE_FORMAT_LABEL_KEYS: Readonly<Record<string, keyof SampleFormatCopy>> = {
	uint8: 'sampleFormatPcmUnsigned8', float32: 'sampleFormatFloat32', float64: 'sampleFormatFloat64',
};

export function exportDialogAudioFormatOptions(copy: Readonly<Record<string, string>>, desktop: boolean) {
	const audio: readonly AudioDescriptor[] = Object.values(MEDIA_EXPORT_FORMATS);
	return audio.filter(descriptor => descriptor.id !== 'custom-ffmpeg' && exportDialogFormatValue(descriptor.id) === descriptor.id
		&& (desktop || isBrowserAudioExportFormat(descriptor)))
		.sort((left, right) => audioFormatPriority(left) - audioFormatPriority(right))
		.map(descriptor => {
			const labelKey = AUDIO_FORMAT_LABEL_KEYS[descriptor.id] ?? descriptor.labelKey;
			return { value: descriptor.id, label: (labelKey ? copy[labelKey] : undefined) ?? descriptor.label };
		});
}

function audioFormatPriority(descriptor: AudioDescriptor): number {
	const commonIndex = COMMON_AUDIO_FORMATS.indexOf(descriptor.id);
	if (commonIndex !== -1) return commonIndex;
	return COMMON_AUDIO_FORMATS.length + (descriptor.lossless ? 0 : 1);
}

function isWaveEncoding(format: string): format is G711WaveFormat {
	return Object.hasOwn(WAVE_ENCODING_LABEL_KEYS, format);
}

function codecModeGroup(format: string) {
	return CODEC_MODE_GROUPS.find(group => Object.hasOwn(group.modes, format));
}

/** Use one format row for each group while retaining the encoding's export and preset ID. */
export function exportDialogFormatValue(format: string): string {
	return isWaveEncoding(format) ? 'wav' : codecModeGroup(format)?.format ?? format;
}

export function exportDialogCodecMode(format: string, desktop: boolean, copy: Readonly<Record<string, string>>) {
	const group = codecModeGroup(format);
	if (!group) return null;
	return {
		label: copy[group.labelKey],
		// A desktop preset opened on the web still shows the encoding it requests.
		options: Object.entries(group.modes)
			.filter(([value]) => desktop || value === format || isBrowserAudioFileFormat(value))
			.map(([value, key]) => ({ value, label: copy[key] })),
	};
}

export function exportDialogSampleFormatOptions(format: string, desktop: boolean, copy: SampleFormatCopy) {
	return [
		...exportDialogSampleFormats(format, desktop).map(value => {
			const labelKey = PCM_SAMPLE_FORMAT_LABEL_KEYS[value];
			return { value, label: labelKey ? copy[labelKey] : copy.sampleFormatPcm.replace('{bits}', value.slice(3)) };
		}),
		...(format === 'wav' ? Object.entries(WAVE_ENCODING_LABEL_KEYS).map(([value, key]) => ({ value, label: copy[key] })) : []),
	];
}

export function changeExportDialogSampleFormat(
	settings: Readonly<Record<string, unknown> & { format: string }>,
	sampleFormat: string,
	desktop: boolean,
	inputChannelCount: number,
) {
	if (settings.format !== 'wav' && !isWaveEncoding(settings.format)) return { ...settings, sampleFormat };
	const patch = isWaveEncoding(sampleFormat) ? { format: sampleFormat } : { format: 'wav', sampleFormat };
	return normalizeExportDialogAudioSettings({ ...settings, ...patch }, desktop, inputChannelCount);
}
