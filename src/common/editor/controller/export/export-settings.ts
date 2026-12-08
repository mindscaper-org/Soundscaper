/* SPDX-License-Identifier: AGPL-3.0-only */

import { mediaExportDefaultBitRate } from '../../media-export.js';
import type { WavBitDepth } from '../../wav.js';
import type { BextMetadataInput } from '../../broadcast-wave.ts';
import { readEmbedChapters, readEmbeddedChapterTrack, type EmbeddedChapterTrack } from '../../export-chapter-track.ts';
import { isEarLayout, type EarLayout } from '../../ear/layouts.ts';
import {
	type LoudnessNormalizationTarget,
	normalizeLoudnessNormalizationTarget,
} from '../../loudness-normalization.ts';

import { nearestMusepackSampleRate } from '../../musepack/musepack-profile.ts';
import { amrProfile, isAmrFormat } from '../../amr/amr-profile.ts';
import { LEGACY_AUDIO_FILE_FORMATS, isLegacyAudioFileFormat, legacyAudioFileDefaultRate } from '../../legacy-audio/legacy-audio-export.ts';
import { isSndfileExportFormat, SNDFILE_EXPORT_FORMATS, SNDFILE_EXPORT_IDS, sndfileFixedSampleRate, type SndfileByteOrder, sndfileByteOrder } from '../../sndfile-formats.ts';

export const EDITOR_EXPORT_FORMATS = Object.freeze([
	'wav',
	'bwf',
	'bw64',
	'aiff',
	'flac',
	'mp3',
	'ogg-vorbis',
	'opus',
	'wavpack',
	'mp2',
	'aac-m4a',
	'he-aac-m4a',
	'ac3',
	'amr-nb',
	'amr-wb',
	'wma',
	'musepack',
	...LEGACY_AUDIO_FILE_FORMATS,
	...SNDFILE_EXPORT_IDS,
	'custom-ffmpeg',
] as const);

export type EditorExportFormat = typeof EDITOR_EXPORT_FORMATS[number];

/** An explicit delivered range, resolved before the settings were queued. */
export interface EditorExportFrameRange {
	readonly startFrame: number;
	readonly endFrame: number;
}

export interface EditorExportSettings {
	readonly mode: 'mix' | 'stems' | 'chapters' | 'clips';
	/** What a chapter split cuts on; meaningful only when the mode is chapters. */
	readonly chapterSource: 'labels' | 'markers';
	readonly chapterLabelTrackId?: string;
	readonly range: 'project' | 'selection' | 'loop' | EditorExportFrameRange;
	readonly format: EditorExportFormat;
	readonly bitDepth: WavBitDepth;
	readonly sampleFormat: unknown;
	readonly byteOrder?: SndfileByteOrder;
	readonly dither: unknown;
	readonly bitRate: number | undefined;
	/** MP3 only: Audacity's bit-rate mode and the value each mode keeps. */
	readonly bitRateMode?: string;
	readonly bitRatePreset?: number;
	readonly vbrQuality?: number;
	readonly averageBitRate?: number;
	/** Opus only: Audacity's VBR Mode — off, on, or constrained. */
	readonly vbrMode?: string;
	readonly quality: number | undefined;
	readonly compressionLevel: number | undefined;
	readonly sampleRate: number;
	readonly channelMapping: unknown;
	readonly metadata: unknown;
	readonly bext?: BextMetadataInput | null;
	readonly adm?: unknown;
	readonly extension: unknown;
	readonly mimeType: unknown;
	readonly customArguments: unknown;
	readonly includeTail: boolean;
	readonly renderAsLoop: boolean;
	/** Older MP3/M4A requests and presets use this opt-in. */
	readonly embedLabelChapters?: boolean;
	readonly embedChapters?: boolean;
	readonly embeddedChapterTrack?: EmbeddedChapterTrack;
	readonly measureLoudness: boolean;
	/** Render an authored ADM programme to two channels for headphones. */
	readonly binaural: boolean;
	readonly earLayout?: EarLayout;
	/** A preset name or explicit target resolved to numbers, or null when not asked for. */
	readonly loudnessNormalization: LoudnessNormalizationTarget | null;
	/**
	 * The mastering sequence this delivery realizes, or null for the ordinary
	 * range delivery. Off by default: a sequence delivery is something asked for.
	 */
	readonly masteringSequenceId: string | null;
}

export function normalizeEditorExportSettings(
	value: Readonly<Record<string, unknown>> = {},
	projectSampleRate: number,
	projectMetadata: unknown = {},
): Readonly<EditorExportSettings> {
	const format = isExportFormat(value.format) ? value.format : 'wav';
	const amr = isAmrFormat(format) ? amrProfile(format) : null;
	const legacy = isLegacyAudioFileFormat(format) ? format : null;
	const sndfile = isSndfileExportFormat(format) ? format : null;
	const musepack = format === 'musepack';
	const defaultSampleRate = musepack ? nearestMusepackSampleRate(projectSampleRate) : projectSampleRate;
	const defaultBitRate = mediaExportDefaultBitRate(format);
	const requestedBitDepth = Number(value.bitDepth);
	const bitDepth = requestedBitDepth === 16 || requestedBitDepth === 20 || requestedBitDepth === 32
		|| format === 'wav' && (requestedBitDepth === 8 || requestedBitDepth === 64)
		? requestedBitDepth
		: 24;
	const floatingPoint = bitDepth === 64 || bitDepth === 32 && (format !== 'wav' || value.floatingPoint !== false);
	const sampleFormat = value.sampleFormat || (sndfile ? SNDFILE_EXPORT_FORMATS[sndfile].defaults.sampleFormat
		: bitDepth === 8 ? 'uint8' : floatingPoint ? `float${bitDepth}` : `int${bitDepth}`);
	const quality = numberOrDefault(value.quality, 5);
	const compressionLevel = numberOrDefault(value.compressionLevel, format === 'flac' ? 5 : 2);
	const embedChapters = readEmbedChapters(value.embedChapters);
	const embeddedChapterTrack = readEmbeddedChapterTrack(value.embeddedChapterTrack);
	return Object.freeze({
		mode: format === 'bw64' || (value.mode !== 'stems' && value.mode !== 'chapters' && value.mode !== 'clips')
			? 'mix'
			: value.mode,
		chapterSource: value.chapterSource === 'markers' ? 'markers' : 'labels',
		...(typeof value.chapterLabelTrackId === 'string' && value.chapterLabelTrackId ? { chapterLabelTrackId: value.chapterLabelTrackId } : {}),
		range: normalizeExportRange(value.range),
		format,
		bitDepth,
		sampleFormat,
		...(format === 'raw' ? { byteOrder: sndfileByteOrder(value.byteOrder) } : {}),
		dither: value.dither ?? 'none',
		bitRate: legacy ? (value.bitRate == null ? defaultBitRate : Number(value.bitRate))
			: defaultBitRate ? Number(value.bitRate) || defaultBitRate : undefined,
		...(format === 'mp3' ? {
			bitRateMode: typeof value.bitRateMode === 'string' && value.bitRateMode
				? value.bitRateMode
				: value.bitRate == null ? 'preset' : 'constant',
			bitRatePreset: numberOrDefault(value.bitRatePreset, 2),
			vbrQuality: numberOrDefault(value.vbrQuality, 2),
			averageBitRate: numberOrDefault(value.averageBitRate, 192),
		} : {}),
		...(format === 'opus' ? {
			vbrMode: typeof value.vbrMode === 'string' && value.vbrMode ? value.vbrMode : 'on',
		} : {}),
		quality: format === 'ogg-vorbis' ? quality : undefined,
		compressionLevel: format === 'flac' || format === 'wavpack' ? compressionLevel : undefined,
		sampleRate: value.sampleRate == null || value.sampleRate === ''
			? (sndfile ? sndfileFixedSampleRate(sndfile, String(sampleFormat)) : undefined)
				?? amr?.sampleRates[0] ?? (legacy ? legacyAudioFileDefaultRate(legacy, projectSampleRate) : defaultSampleRate)
			: Number(value.sampleRate),
		channelMapping: value.channelMapping || (amr ? 'mono' : legacy || sndfile || musepack ? undefined : 'preserve'),
		metadata: value.metadata || projectMetadata,
		...((format === 'bwf' || format === 'bw64') ? {
			bext: value.bext as BextMetadataInput | null | undefined,
		} : {}),
		...(format === 'bw64' || value.earLayout ? { adm: value.adm } : {}),
		extension: value.extension,
		mimeType: value.mimeType,
		customArguments: value.customArguments,
		includeTail: value.includeTail === true,
		renderAsLoop: value.renderAsLoop === true,
		embedLabelChapters: value.embedLabelChapters === true,
		...(embedChapters === undefined ? {} : { embedChapters }),
		...(embeddedChapterTrack === undefined ? {} : { embeddedChapterTrack }),
		measureLoudness: value.measureLoudness === true,
		binaural: value.binaural === true,
		...(value.earLayout == null || value.earLayout === '' ? {} : { earLayout: normalizeEarLayout(value.earLayout) }),
		loudnessNormalization: normalizeLoudnessNormalizationTarget(value.loudnessNormalization),
		masteringSequenceId: typeof value.masteringSequenceId === 'string' && value.masteringSequenceId !== ''
			? value.masteringSequenceId
			: null,
	});
}

function isExportFormat(value: unknown): value is EditorExportFormat {
	return typeof value === 'string' && (EDITOR_EXPORT_FORMATS as readonly string[]).includes(value);
}

function numberOrDefault(value: unknown, fallback: number): number {
	const number = Number(value);
	return Number.isFinite(number) ? number : fallback;
}

/**
 * Keep an already-resolved range, rather than collapsing it to the whole project.
 *
 * A batch member names its material once, when the batch is built, and freezes
 * the frames it resolved to; the queue then replays those settings through this
 * normalizer on its way to the export. Accepting only the words left every such
 * member delivering the entire project under the label of the region, selection,
 * or loop it was queued for.
 */
function normalizeExportRange(value: unknown): EditorExportSettings['range'] {
	if (value === 'selection' || value === 'loop') return value;
	if (!value || typeof value !== 'object') return 'project';
	const record = value as Readonly<Record<string, unknown>>;
	const { startFrame, endFrame } = record;
	if (typeof startFrame !== 'number' || !Number.isSafeInteger(startFrame) || startFrame < 0
		|| typeof endFrame !== 'number' || !Number.isSafeInteger(endFrame) || endFrame <= startFrame) {
		throw new RangeError('Resolved export range must have increasing non-negative safe integer frame bounds.');
	}
	return Object.freeze({ startFrame, endFrame });
}

function normalizeEarLayout(value: unknown): EarLayout {
	if (!isEarLayout(value)) throw new RangeError('The EBU EAR output layout is unsupported.');
	return value;
}
