import { isFloatingPointExportSampleFormat, mediaExportDefaultBitRate } from '../media-export.js';
import { resolveSelectionRange } from '../selection-range.ts';
import { videoExportPlanFormat, videoExportRequestFormat } from '../video-export-request-format.ts';
import { isLegacyVideoDelivery, legacyVideoFixedCanvas, LEGACY_VIDEO_DELIVERIES } from '../wmv/legacy-video-delivery.ts';
import { exportDialogEmbeddedChapterRequest } from './export-dialog-embedded-chapters.ts';
import { exportDialogSupportsLoudnessNormalization } from './export-dialog-loudness.ts';
import {
	assertVideoDialogCanvasSize,
	statedVideoAudioLayout,
	statedVideoCanvas,
	statedVideoCaptions,
	statedVideoDeliveryTarget,
	statedVideoQuality,
} from './export-preset-model.ts';

export const VIDEO_EXPORT_DIALOG_FORMATS = Object.freeze([
	Object.freeze({
		id: 'video-mp4',
		labelKey: 'videoExportMp4',
	}),
	Object.freeze({
		id: 'video-webm',
		labelKey: 'videoExportWebm',
	}),
	...Object.values(LEGACY_VIDEO_DELIVERIES).map(({ id, label }) => Object.freeze({
		id: `video-${id}`, labelKey: `videoExportLegacy-${id}`, label, productId: 'framescaper', desktopOnly: false,
	})),
	Object.freeze({ id: 'video-wmv7', labelKey: 'videoExportWmv7', productId: 'framescaper', desktopOnly: false }),
	Object.freeze({ id: 'video-wmv8', labelKey: 'videoExportWmv8', productId: 'framescaper', desktopOnly: false }),
	Object.freeze({ id: 'video-cineform', labelKey: 'videoExportCineForm', desktopOnly: true, productId: 'framescaper' }),
	Object.freeze({ id: 'video-mov', labelKey: 'videoExportMov', desktopOnly: true, productId: 'soundscaper' }),
]);

const VIDEO_EXPORT_DIALOG_FORMAT_IDS = new Set(VIDEO_EXPORT_DIALOG_FORMATS.map(({ id }) => id));

export function isVideoExportDialogFormat(format) {
	return VIDEO_EXPORT_DIALOG_FORMAT_IDS.has(format);
}

/**
 * The export request the dialog's settings mean.
 *
 * Declared as a plain record rather than a union of the audio and video shapes:
 * the two branches share almost nothing, so a union makes every caller narrow
 * before reading a field that is obviously there, and the request is validated
 * by the plan builder rather than by this type.
 *
 * @returns {Record<string, unknown>}
 */
export function createExportDialogRequest(settings, options = {}) {
	const metadata = options.metadata || {};
	const selection = settings.range === 'selection' && options.project ? resolveSelectionRange(options.project) : null;
	const range = selection ? { startFrame: selection.startFrame, endFrame: selection.endFrame } : settings.range;
	if (isVideoExportDialogFormat(settings.format)) {
		assertVideoDialogCanvasSize(settings);
		const quality = statedVideoQuality(settings);
		const audioLayout = statedVideoAudioLayout(settings);
		const captions = options.captionDeliveryUnavailable ? null : statedVideoCaptions(settings, options.captionBurnInOnly);
		const target = statedVideoDeliveryTarget(settings);
		const targetOptions = target ? { ...target.options } : null;
		// A target states its format the way a plan does; the request states it the
		// way the dialog does, because that prefix is what the export router reads
		// to send a delivery down the video path at all. Passing the plan spelling
		// through sent every targeted delivery to the audio path, where an
		// unrecognized format quietly becomes WAV.
		if (targetOptions && targetOptions.format !== undefined) {
			targetOptions.format = videoExportRequestFormat(targetOptions.format);
		}
		const format = videoExportPlanFormat(targetOptions?.format ?? settings.format);
		const pictureOnly = isLegacyVideoDelivery(format) && LEGACY_VIDEO_DELIVERIES[format].audioCodec === null;
		const fixed = legacyVideoFixedCanvas(format);
		const stated = statedVideoCanvas(settings);
		const canvas = fixed && stated.size
			? { frameRate: fixed.frameRate, ...stated }
			: { ...fixed, ...stated };
		// The target's canvas is the starting point and the dialog refines it field
		// by field. Replacing it wholesale meant that stating any one field — a
		// background colour, a rate — dropped the target's geometry entirely, and
		// the delivery went out at the automatic canvas while the request still
		// named the target it was no longer delivering.
		const targetCanvas = targetOptions?.canvas;
		const mergedCanvas = targetCanvas && typeof targetCanvas === 'object'
			? { ...targetCanvas, ...canvas }
			: canvas;
		return {
			mode: 'mix',
			range,
			format: settings.format,
			metadata,
			// A delivery target supplies the geometry and codec it stands for;
			// anything the dialog states explicitly still wins over it, which is
			// what makes the target a starting point rather than a lock.
			...(targetOptions ? { ...targetOptions, deliveryTarget: target.presetId } : {}),
			...(target?.degradedFrom ? { degradedFrom: target.degradedFrom } : {}),
			// Attached only when the dialog actually states geometry or a tier, so
			// an untouched dialog produces the request it always produced.
			...(Object.keys(mergedCanvas).length > 0 ? { canvas: mergedCanvas } : {}),
			...(quality ? { quality } : {}),
			...(audioLayout && !pictureOnly ? { audioLayout } : {}),
			...(settings.videoAudioCodec === 'ac3' && ['video-mp4', 'video-mov'].includes(settings.format) && settings.includeAudio !== false
				? { audioCodec: 'ac3' } : {}),
			...(settings.includeAudio === false || pictureOnly ? { includeAudio: false } : {}),
			...(captions ? { captions } : {}),
		};
	}
	const floatingPoint = isFloatingPointExportSampleFormat(settings.sampleFormat);
	return {
		mode: settings.format === 'bw64' ? 'mix' : settings.mode,
		...(settings.mode === 'chapters' ? { chapterSource: settings.chapterSource === 'markers' ? 'markers' : 'labels' } : {}),
		range,
		format: settings.format,
		...(['bwf', 'bw64'].includes(settings.format) ? { bext: options.bext ?? settings.bext } : {}),
		...(settings.format === 'bw64' || settings.earLayout ? { adm: options.adm ?? settings.adm } : {}),
		sampleFormat: settings.sampleFormat,
		bitDepth: Number(settings.sampleFormat.replace(/\D/g, '')) || undefined,
		floatingPoint,
		bitRate: mediaExportDefaultBitRate(settings.format) !== undefined ? Number(settings.bitRate) : undefined,
		/* MP3 states every mode's own value so the encoder can pick the named one. */
		...(settings.format === 'mp3' ? {
			bitRateMode: settings.bitRateMode || 'preset',
			bitRatePreset: statedNumber(settings.bitRatePreset, 2),
			vbrQuality: statedNumber(settings.vbrQuality, 2),
			averageBitRate: statedNumber(settings.averageBitRate, 192),
		} : {}),
		...(settings.format === 'opus' ? { vbrMode: settings.vbrMode || 'on' } : {}),
		quality: settings.format === 'ogg-vorbis' ? Number(settings.quality) : undefined,
		compressionLevel: ['flac', 'wavpack'].includes(settings.format) ? Number(settings.compressionLevel) : undefined,
		sampleRate: Number(settings.sampleRate),
		channelMapping: options.channelMapping,
		dither: floatingPoint ? 'none' : settings.dither,
		metadata,
		extension: settings.customExtension,
		mimeType: settings.customMimeType,
		customArguments: settings.customArguments.split(/\r?\n/).map((argument) => argument.trim()).filter(Boolean),
		includeTail: settings.mode === 'clips' || (settings.range === 'loop' && settings.renderAsLoop) ? false : settings.includeTail,
		...(settings.range === 'loop' && settings.mode === 'mix' && settings.renderAsLoop === true ? { renderAsLoop: true } : {}),
		...exportDialogEmbeddedChapterRequest(settings, options.project),
		// Stated only when a target was chosen: there is no default target, and an
		// untouched dialog must keep producing the request it always produced.
		...(exportDialogSupportsLoudnessNormalization(settings) && settings.loudnessNormalization ? { loudnessNormalization: settings.loudnessNormalization } : {}),
		...(settings.mode === 'mix' && settings.binaural ? { binaural: true } : {}),
		...(settings.mode === 'mix' && settings.earLayout ? { earLayout: settings.earLayout } : {}),
		...(settings.masteringSequenceId ? { masteringSequenceId: settings.masteringSequenceId } : {}),
	};
}

/** A dialog control the caller did not state falls back to its own default. */
function statedNumber(value, fallback) {
	const requested = Number(value);
	return Number.isFinite(requested) ? requested : fallback;
}
