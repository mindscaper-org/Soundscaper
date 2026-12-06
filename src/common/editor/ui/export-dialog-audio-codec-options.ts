/* SPDX-License-Identifier: AGPL-3.0-only */
import { isSd2ExportSampleFormat, SD2_EXPORT_PROFILE } from '../sd2-export-profile.ts';
import { WMA_EXPORT_BITRATES, WMA_EXPORT_SAMPLE_RATES } from '../wma/wma-export-profile.ts';
import { MUSEPACK_PROFILE } from '../musepack/musepack-profile.ts';
import { amrProfile, isAmrFormat } from '../amr/amr-profile.ts';
import { isLegacyAudioFileFormat, legacyAudioFileDefaultMapping, legacyAudioFileProfile } from '../legacy-audio/legacy-audio-export.ts';
import { legacyAudioExportProfile } from '../legacy-audio/legacy-audio-profile.ts';
import { earOutputChannelCount } from '../ear/layouts.ts';

/** Pure option projection shared by the browser and desktop export dialog. */

import { desktopCodecMessage, type DesktopCodecCopy } from '../desktop-codec-presentation.ts';
import {
	desktopExportBitRates,
	desktopExportFlacSampleFormats,
	desktopExportMaximumSampleRate,
	desktopExportSampleRates,
	desktopExportVorbisQualities,
	desktopExportWavPackCompressionLevels,
} from './desktop-export-codec-model.ts';
import { isBrowserAudioFileFormat } from '../browser-audio-export-capabilities.ts';
import { getMediaExportFormat, mediaExportDefaultBitRate } from '../media-export.js';
import { browserDedicatedAudioEncodeBitRates } from '../browser-dedicated-audio-profiles.ts';
import { exportDialogSupportsLoudnessNormalization } from './export-dialog-loudness.ts';
import { isSndfileExportFormat, sndfileFixedSampleRate, sndfileMaximumChannels, sndfileMaximumSampleRate, sndfileRepresentableRate } from '../sndfile-formats.ts';

interface DialogOption {
	readonly value: string;
	readonly label: string;
}

/**
 * Audacity's MP3 rows, ported verbatim. The four modes are its Bit Rate Mode
 * choices; the preset and variable rows carry its own labels, and the average
 * and constant rows reuse the plain kbps list.
 */
const MP3_BIT_RATE_MODE_COPY_KEYS: Readonly<Record<string, string>> = Object.freeze({
	preset: 'bitRateModePreset',
	variable: 'bitRateModeVariable',
	average: 'bitRateModeAverage',
	constant: 'bitRateModeConstant',
});
const MP3_PRESET_COPY_KEYS = Object.freeze([
	'mp3PresetExcessive', 'mp3PresetExtreme', 'mp3PresetStandard', 'mp3PresetMedium',
]);
/** Audacity's Opus VBR Mode row, in its own option order. */
const OPUS_VBR_MODE_COPY_KEYS: Readonly<Record<string, string>> = Object.freeze({
	off: 'vbrModeOff', on: 'vbrModeOn', constrained: 'vbrModeConstrained',
});
const MP3_VARIABLE_RANGES = Object.freeze([
	'220-260 kbps', '200-250 kbps', '170-210 kbps', '155-195 kbps', '145-185 kbps',
	'110-150 kbps', '95-135 kbps', '80-120 kbps', '65-105 kbps', '45-85 kbps',
]);

const BROWSER_BIT_RATES: Readonly<Record<string, readonly number[]>> = Object.freeze({
	mp3: browserDedicatedAudioEncodeBitRates('mp3'),
	opus: browserDedicatedAudioEncodeBitRates('opus'),
	mp2: browserDedicatedAudioEncodeBitRates('mp2'),
	wma: WMA_EXPORT_BITRATES,
	'aac-m4a': Object.freeze([96, 128, 160, 192, 256, 320]),
});
const BROWSER_STEREO_FORMATS = new Set(['mp3', 'ogg-vorbis', 'opus', 'mp2', 'wma']);
const COMMON_SAMPLE_RATES = Object.freeze([
	8_000, 16_000, 22_050, 32_000, 44_100, 48_000, 88_200, 96_000, 192_000, 384_000,
]);
const BROWSER_EXACT_SAMPLE_RATES: Readonly<Record<string, readonly number[]>> = Object.freeze({
	mp3: Object.freeze([32_000, 44_100, 48_000]),
	mp2: Object.freeze([32_000, 44_100, 48_000]),
	opus: Object.freeze([48_000]),
	wma: WMA_EXPORT_SAMPLE_RATES,
});
const BROWSER_MAXIMUM_SAMPLE_RATES: Readonly<Record<string, number>> = Object.freeze({
	flac: 192_000,
	'ogg-vorbis': 192_000,
	opus: 48_000,
	wavpack: 192_000,
	mp3: 48_000,
	mp2: 48_000,
	wma: 48_000,
	'aac-m4a': 96_000,
});

export function exportDialogBitRateOptions(
	format: unknown,
	desktop: boolean,
	sampleRate?: unknown,
	channelCount?: unknown,
): readonly DialogOption[] {
	const audioFormat = String(format);
	if (audioFormat === 'aac-adts' || audioFormat === 'mp2-lsf') {
		const profile = legacyAudioFileProfile(audioFormat);
		return numericOptions(profile.bitrateKbps(Number(channelCount), Number(sampleRate) || profile.sampleRates[0]!), ' kbps');
	}
	if (!desktop && isAmrFormat(audioFormat)) return numericOptions(amrProfile(audioFormat).bitrates, ' kbps');
	let rates = desktop
		? desktopExportBitRates(format, sampleRate, channelCount)
		: BROWSER_BIT_RATES[String(format)] ?? [];
	if (!desktop && String(format) === 'mp2') {
		rates = browserDedicatedAudioEncodeBitRates('mp2', channelCount);
	}
	if (String(format) === 'mp3') {
		const minimum = mp3MinimumBitrate(sampleRate, channelCount);
		rates = rates.filter((rate) => rate >= minimum);
	}
	return numericOptions(rates, ' kbps');
}

/**
 * The reviewed MPEG-1 Layer III profile refuses the lowest rates at the wider
 * sample-rate and channel tuples, so the dialog must not offer them.
 */
function mp3MinimumBitrate(sampleRate: unknown, channelCount: unknown): number {
	const rate = Number(sampleRate);
	const channels = Number(channelCount);
	if (rate === 32_000) return channels === 1 ? 40 : 48;
	if (rate === 44_100) return channels === 1 ? 56 : 64;
	/* Only the reviewed MPEG-1 rates carry the tuple minimum. */
	return rate === 48_000 ? 64 : 0;
}

/** Audacity's four MP3 Bit Rate Mode choices, in its own order. */
export function exportDialogMp3BitRateModeOptions(
	copy: Readonly<Record<string, unknown>>,
): readonly DialogOption[] {
	return localizedOptions(MP3_BIT_RATE_MODE_COPY_KEYS, copy);
}

/**
 * The Quality row for the selected mode. Preset and variable carry Audacity's
 * own named rows; average and constant reuse the admitted kbps list.
 */
export function exportDialogMp3QualityOptions(
	mode: unknown,
	copy: Readonly<Record<string, unknown>>,
	desktop: boolean,
	sampleRate?: unknown,
	channelCount?: unknown,
): readonly DialogOption[] {
	if (String(mode) === 'preset') {
		return Object.freeze(MP3_PRESET_COPY_KEYS.map((key, index) => Object.freeze({
			value: String(index), label: String(copy[key] ?? key),
		})));
	}
	if (String(mode) === 'variable') {
		return Object.freeze(MP3_VARIABLE_RANGES.map((range, index) => Object.freeze({
			value: String(index),
			label: index === 0 ? String(copy.mp3VariableBest ?? range)
				: index === MP3_VARIABLE_RANGES.length - 1 ? String(copy.mp3VariableSmallest ?? range)
					: range,
		})));
	}
	return exportDialogBitRateOptions('mp3', desktop, sampleRate, channelCount);
}

/** Audacity's three Opus VBR Mode choices. */
export function exportDialogOpusVbrModeOptions(
	copy: Readonly<Record<string, unknown>>,
): readonly DialogOption[] {
	return localizedOptions(OPUS_VBR_MODE_COPY_KEYS, copy);
}

/** The settings key that the Quality row writes for the selected mode. */
export function exportDialogMp3QualityKey(mode: unknown): string {
	if (String(mode) === 'preset') return 'bitRatePreset';
	if (String(mode) === 'variable') return 'vbrQuality';
	return String(mode) === 'average' ? 'averageBitRate' : 'bitRate';
}

export function exportDialogBitRateSelectionReason(
	format: unknown,
	bitRate: unknown,
	options: readonly DialogOption[],
	desktop: boolean, copy?: DesktopCodecCopy,
): string | null {
	if (!desktop || mediaExportDefaultBitRate(String(format)) === undefined
		|| options.some(({ value }) => value === String(bitRate))) return null;
	return copy ? desktopCodecMessage('codecBitrate', copy) : 'The selected bitrate would be changed by this codec at the current sample rate and channel count.';
}

export function exportDialogVorbisQualityOptions(desktop: boolean): readonly DialogOption[] {
	const qualities = desktop ? desktopExportVorbisQualities() : Array.from({ length: 11 }, (_, index) => index);
	return numericOptions(qualities);
}

export function exportDialogMaximumAudioSampleRate(format: unknown, desktop: boolean): number {
	if (isSndfileExportFormat(format)) return sndfileMaximumSampleRate(format);
	const profile = exportDialogLegacyAudioProfile(format);
	if (profile) return Math.max(...profile.sampleRates);
	const audioFormat = String(format);
	if (isAmrFormat(audioFormat)) return amrProfile(audioFormat).sampleRates[0];
	return desktop
		? desktopExportMaximumSampleRate(format)
		: BROWSER_MAXIMUM_SAMPLE_RATES[String(format)] ?? 384_000;
}

export function constrainExportDialogSampleRate(value: unknown, format: unknown, desktop: boolean): string {
	const maximum = exportDialogMaximumAudioSampleRate(format, desktop);
	const numeric = Number(value);
	const requested = Number.isFinite(numeric) && numeric > 0 ? Math.round(numeric) : 48_000;
	const bounded = Math.max(8_000, Math.min(requested, maximum));
	const exactRates = exactSampleRates(format, desktop);
	if (exactRates.length === 0) return String(bounded);
	return String(exactRates.reduce((nearest, candidate) => (
		Math.abs(candidate - bounded) < Math.abs(nearest - bounded) ? candidate : nearest
	), exactRates[0] ?? maximum));
}

export function exportDialogSampleRateSuggestions(
	maximumSampleRate: number,
	projectSampleRate: unknown,
	format?: unknown,
	desktop = false,
): readonly number[] {
	const exactRates = exactSampleRates(format, desktop);
	const candidates = exactRates.length > 0
		? [...exactRates]
		: [...COMMON_SAMPLE_RATES, Number(projectSampleRate)];
	return Object.freeze(candidates.filter((value, index) => (
		Number.isSafeInteger(value) && value > 0 && value <= maximumSampleRate
		&& candidates.indexOf(value) === index
	)));
}

export function exportDialogSampleFormats(format: unknown, desktop: boolean): readonly string[] {
	if (format === 'sd2') return desktop ? SD2_EXPORT_PROFILE.sampleFormats : [];
	if (desktop && String(format) === 'flac') return desktopExportFlacSampleFormats();
	if (!desktop && String(format) === 'flac') return Object.freeze(['int24']);
	if (String(format) === 'wavpack') return Object.freeze(['float32']);
	const descriptor = getMediaExportFormat(String(format)) as Readonly<{ sampleFormats?: readonly string[] }>;
	return Object.freeze([...(descriptor.sampleFormats ?? [])]);
}

export function exportDialogDefaultSampleFormat(
	format: unknown,
	desktop: boolean,
	fallback: unknown,
): string {
	if (format === 'sd2') return SD2_EXPORT_PROFILE.defaults.sampleFormat;
	let descriptor: Readonly<{ defaults?: Readonly<{ sampleFormat?: unknown }> }>;
	try {
		descriptor = getMediaExportFormat(String(format)) as Readonly<{
			defaults?: Readonly<{ sampleFormat?: unknown }>;
		}>;
	} catch {
		return typeof fallback === 'string' ? fallback : '';
	}
	const supported = exportDialogSampleFormats(format, desktop);
	const preferred = descriptor.defaults?.sampleFormat;
	return typeof preferred === 'string' && supported.includes(preferred)
		? preferred
		: supported[0] ?? (typeof fallback === 'string' ? fallback : '');
}

export function exportDialogCompressionLevels(format: unknown, desktop: boolean): readonly number[] {
	if (String(format) === 'flac') return Object.freeze(Array.from({ length: 9 }, (_, level) => level));
	if (String(format) !== 'wavpack') return Object.freeze([]);
	return desktop ? desktopExportWavPackCompressionLevels() : Object.freeze([2]);
}

/** Project the dialog's current mapping to the number of channels it will emit. */
export function exportDialogOutputChannelCount(
	settings: Readonly<Record<string, unknown>>,
	inputChannelCount: unknown = 2,
): number | null {
	const requestedInputCount = Number(inputChannelCount);
	const inputCount = Number.isSafeInteger(requestedInputCount)
		&& requestedInputCount >= 1 && requestedInputCount <= 32 ? requestedInputCount : 2;
	if (settings.earLayout) return earOutputChannelCount(settings.earLayout);
	if (settings.binaural === true) return 2;
	const mapping = settings.channelMapping;
	if (mapping == null || mapping === 'preserve') return inputCount;
	if (mapping === 'mono') return 1;
	if (mapping === 'stereo') return 2;
	let value = mapping;
	if (mapping === 'custom') {
		try { value = JSON.parse(String(settings.channelMatrix ?? '')); }
		catch { return null; }
	}
	const channels = Array.isArray(value)
		? value
		: value && typeof value === 'object'
			? (value as Readonly<{ channels?: unknown }>).channels
			: null;
	return Array.isArray(channels) && channels.length >= 1 && channels.length <= 32
		? channels.length
		: null;
}

/** Normalize stale preset/input values before they reach a codec request. */
export function normalizeExportDialogAudioSettings(
	settings: Readonly<Record<string, unknown>>,
	desktop: boolean,
	inputChannelCount: unknown = 2,
): Readonly<Record<string, unknown>> {
	if (settings.format === 'bw64') settings = normalizeBw64DialogSettings(settings);
	if (settings.format === 'sd2') settings = {
		...settings, mode: 'mix', embedChapters: false,
		sampleFormat: isSd2ExportSampleFormat(settings.sampleFormat) ? settings.sampleFormat : SD2_EXPORT_PROFILE.defaults.sampleFormat,
	};
	if (settings.earLayout && (settings.mode !== 'mix' || settings.format === 'bw64' || String(settings.format).startsWith('video-'))) {
		settings = Object.freeze({ ...settings, earLayout: '' });
	}
	// Split output preserves its channel layout; an old mix's rendering choices
	// must not make the capability query describe a different delivery.
	if (['clips', 'chapters', 'stems'].includes(String(settings.mode)) && (settings.binaural === true || settings.loudnessNormalization)) {
		settings = Object.freeze({ ...settings, binaural: false, loudnessNormalization: '' });
	}
	if (settings.mode === 'mix' && settings.loudnessNormalization && !exportDialogSupportsLoudnessNormalization(settings)) {
		settings = Object.freeze({ ...settings, loudnessNormalization: '' });
	}
	const format = String(settings.format ?? '');
	if (isSndfileExportFormat(format)) {
		const sampleFormat = String(settings.sampleFormat);
		const fixedRate = sndfileFixedSampleRate(format, sampleFormat);
		const maximumChannels = sndfileMaximumChannels(format, sampleFormat);
		const projected = normalizeExportDialogChannelMatrix(settings);
		const channels = exportDialogOutputChannelCount(projected, inputChannelCount);
		const mapping = channels !== null && channels > maximumChannels ? (maximumChannels === 1 ? 'mono' : 'stereo') : projected.channelMapping;
		const outputChannels = mapping === 'mono' ? 1 : mapping === 'stereo' ? 2 : channels ?? 2;
		const rate = Number(constrainExportDialogSampleRate(projected.sampleRate, format, desktop));
		return Object.freeze({ ...projected, channelMapping: mapping, dither: 'none',
			...(channels !== null && channels > maximumChannels ? { binaural: false, earLayout: '' } : {}),
			sampleRate: String(fixedRate ?? sndfileRepresentableRate(format, rate, sampleFormat, outputChannels)),
		});
	}
	if (['wav', 'bwf', 'bw64', 'aiff', 'sd2'].includes(format)) {
		const sampleRate = constrainExportDialogSampleRate(settings.sampleRate, format, desktop);
		return settings.sampleRate === sampleRate ? settings : Object.freeze({ ...settings, sampleRate });
	}
	const legacy = exportDialogLegacyAudioProfile(format);
	if (legacy) {
		settings = normalizeExportDialogChannelMatrix(settings);
		const channels = exportDialogOutputChannelCount(settings, inputChannelCount);
		const spatial = channels !== null && legacy.channelCounts.includes(channels);
		const mapping = settings.channelMapping === 'custom' || spatial ? settings.channelMapping ?? 'preserve'
			: isLegacyAudioFileFormat(format) ? legacyAudioFileDefaultMapping(format, channels ?? 0) : 'stereo';
		return Object.freeze({
			...settings, channelMapping: mapping, dither: 'none',
			sampleRate: constrainExportDialogSampleRate(settings.sampleRate, format, desktop),
			...((format === 'aac-adts' || format === 'mp2-lsf') ? { bitRate: closestOption(settings.bitRate,
				exportDialogBitRateOptions(format, desktop), Number(mediaExportDefaultBitRate(format))) } : {}),
			...(spatial ? {} : { binaural: false, earLayout: '' }),
		});
	}
	// Both current WavPack providers deliver float32. Retire old integer preset
	// choices before they can quantize or dither the PCM for a float container.
	if (format === 'wavpack' && (settings.sampleFormat !== 'float32' || settings.dither !== 'none')) {
		settings = Object.freeze({ ...settings, sampleFormat: 'float32', dither: 'none' });
	}
	if (isAmrFormat(format)) {
		const profile = amrProfile(format);
		const bitRate = Number(settings.bitRate);
		return Object.freeze({ ...settings, sampleRate: String(profile.sampleRates[0]),
			channelMapping: 'mono', binaural: false, earLayout: '', dither: 'none',
			bitRate: String(profile.bitrates.includes(bitRate) ? bitRate : profile.defaultBitrate) });
	}
	if (desktop) return normalizeDesktopDialogBitRate(settings, format, inputChannelCount);
	if (!isBrowserAudioFileFormat(format)) return settings;
	const patch: Record<string, unknown> = {};
	setChanged(patch, settings, 'sampleRate', constrainExportDialogSampleRate(settings.sampleRate, format, false));
	const projected = normalizeExportDialogChannelMatrix(settings);
	if (projected !== settings) {
		patch.channelMapping = projected.channelMapping;
		patch.channelMatrix = projected.channelMatrix;
	}
	const outputChannels = exportDialogOutputChannelCount(projected, inputChannelCount);
	if (BROWSER_STEREO_FORMATS.has(format) && outputChannels !== null && outputChannels > 2) patch.channelMapping = 'stereo';
	if (Object.hasOwn(BROWSER_BIT_RATES, format)) {
		const options = exportDialogBitRateOptions(
			format, false, patch.sampleRate ?? settings.sampleRate,
			exportDialogOutputChannelCount({ ...projected, ...patch }, inputChannelCount),
		);
		const fallback = Number((getMediaExportFormat(format) as Readonly<{
			defaults?: Readonly<{ bitRate?: unknown }>;
		}>).defaults?.bitRate ?? options[0]?.value);
		setChanged(patch, settings, 'bitRate', closestOption(settings.bitRate, options, fallback));
		if (format === 'mp3') {
			setChanged(patch, settings, 'averageBitRate', closestOption(
				settings.averageBitRate ?? settings.bitRate, options, fallback,
			));
			setChanged(patch, settings, 'bitRateMode', Object.hasOwn(
				MP3_BIT_RATE_MODE_COPY_KEYS, String(settings.bitRateMode),
			) ? String(settings.bitRateMode) : 'preset');
			setChanged(patch, settings, 'bitRatePreset', clampedIndex(settings.bitRatePreset, 3, 2));
			setChanged(patch, settings, 'vbrQuality', clampedIndex(settings.vbrQuality, 9, 2));
		}
	}
	if (format === 'opus') {
		setChanged(patch, settings, 'vbrMode', Object.hasOwn(
			OPUS_VBR_MODE_COPY_KEYS, String(settings.vbrMode),
		) ? String(settings.vbrMode) : 'on');
	}
	if (format === 'ogg-vorbis') {
		setChanged(patch, settings, 'quality', closestOption(
			settings.quality, exportDialogVorbisQualityOptions(false), 5,
		));
	}
	if (format === 'flac' || format === 'wavpack') {
		const levels = numericOptions(exportDialogCompressionLevels(format, false));
		setChanged(patch, settings, 'compressionLevel', closestOption(
			settings.compressionLevel, levels, format === 'flac' ? 5 : 2,
		));
	}
	return Object.keys(patch).length > 0 ? Object.freeze({ ...settings, ...patch }) : settings;
}

function normalizeBw64DialogSettings(settings: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
	const patch: Record<string, unknown> = {};
	setChanged(patch, settings, 'mode', 'mix');
	setChanged(patch, settings, 'channelMapping', 'preserve');
	setChanged(patch, settings, 'binaural', false);
	const adm = settings.adm;
	if (adm && typeof adm === 'object' && 'mode' in adm && adm.mode === 'passthrough') {
		setChanged(patch, settings, 'range', 'project');
		setChanged(patch, settings, 'masteringSequenceId', '');
		setChanged(patch, settings, 'includeTail', false);
		setChanged(patch, settings, 'renderAsLoop', false);
		setChanged(patch, settings, 'dither', 'none');
		const geometry = 'geometry' in adm ? adm.geometry : null;
		if (geometry && typeof geometry === 'object' && 'sampleRate' in geometry && 'bitDepth' in geometry) {
			setChanged(patch, settings, 'sampleRate', String(geometry.sampleRate));
			setChanged(patch, settings, 'sampleFormat', `int${String(geometry.bitDepth)}`);
		}
	}
	return Object.keys(patch).length > 0 ? Object.freeze({ ...settings, ...patch }) : settings;
}

function normalizeDesktopDialogBitRate(
	settings: Readonly<Record<string, unknown>>, format: string, inputChannelCount: unknown,
): Readonly<Record<string, unknown>> {
	const mode = settings.bitRateMode;
	const key = format === 'aac-m4a' || (format === 'mp3' && mode === 'constant') ? 'bitRate'
		: format === 'mp3' && mode === 'average' ? 'averageBitRate' : null;
	if (key === null) return settings;
	const rates = exportDialogBitRateOptions(format, true, settings.sampleRate, exportDialogOutputChannelCount(settings, inputChannelCount));
	if (rates.length === 0) return settings;
	const bitRate = closestOption(settings[key], rates, Number(mediaExportDefaultBitRate(format)));
	return settings[key] === bitRate ? settings : Object.freeze({ ...settings, [key]: bitRate });
}

function normalizeExportDialogChannelMatrix(settings: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
	if (!settings.channelMapping || typeof settings.channelMapping !== 'object') return settings;
	try {
		return { ...settings, channelMapping: 'custom', channelMatrix: JSON.stringify(settings.channelMapping) };
	} catch {
		return { ...settings, channelMapping: 'custom', channelMatrix: '' };
	}
}

/** Expose only formats with an admitted metadata writer. */
export function exportDialogMetadataAvailable(format: unknown, desktop: boolean): boolean {
	return format !== 'sd2' && format !== 'wma' && !isAmrFormat(String(format)) && !isSndfileExportFormat(format) && !exportDialogLegacyAudioProfile(format)
		&& (desktop || String(format) !== 'custom-ffmpeg');
}

export function exportDialogMetadata(
	format: unknown,
	desktop: boolean,
	metadata: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
	return exportDialogMetadataAvailable(format, desktop) ? metadata : Object.freeze({});
}

function exactSampleRates(format: unknown, desktop: boolean): readonly number[] {
	const profile = exportDialogLegacyAudioProfile(format);
	if (profile) return profile.sampleRates;
	const audioFormat = String(format);
	if (isAmrFormat(audioFormat)) return amrProfile(audioFormat).sampleRates;
	return desktop
		? desktopExportSampleRates(format)
		: BROWSER_EXACT_SAMPLE_RATES[String(format)] ?? [];
}

export function exportDialogLegacyAudioProfile(format: unknown) {
	if (typeof format !== 'string') return null;
	if (format === 'musepack') return MUSEPACK_PROFILE;
	if (isLegacyAudioFileFormat(format)) return legacyAudioFileProfile(format);
	return format === 'ac3' ? legacyAudioExportProfile(format) : null;
}

function localizedOptions(
	keys: Readonly<Record<string, string>>,
	copy: Readonly<Record<string, unknown>>,
): readonly DialogOption[] {
	return Object.freeze(Object.entries(keys).map(([value, key]) => (
		Object.freeze({ value, label: String(copy[key] ?? value) })
	)));
}

function numericOptions(values: readonly number[], suffix = ''): readonly DialogOption[] {
	return Object.freeze(values.map((number) => {
		const value = String(number);
		return Object.freeze({ value, label: `${value}${suffix}` });
	}));
}

/** Keep a stale preset or variable-quality index inside its own row. */
function clampedIndex(value: unknown, maximum: number, fallback: number): string {
	const requested = Number(value);
	if (!Number.isSafeInteger(requested)) return String(fallback);
	return String(Math.max(0, Math.min(requested, maximum)));
}

function closestOption(
	value: unknown,
	options: readonly DialogOption[],
	fallback: number,
): string {
	const requested = Number(value);
	const target = Number.isFinite(requested) ? requested : fallback;
	return options.reduce((nearest, option) => (
		Math.abs(Number(option.value) - target) < Math.abs(Number(nearest.value) - target)
			? option
			: nearest
	), options[0] ?? Object.freeze({ value: String(fallback), label: String(fallback) })).value;
}

function setChanged(
	patch: Record<string, unknown>,
	settings: Readonly<Record<string, unknown>>,
	key: string,
	value: unknown,
): void {
	if (settings[key] !== value) patch[key] = value;
}
