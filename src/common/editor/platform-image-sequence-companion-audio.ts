/* SPDX-License-Identifier: AGPL-3.0-only */

import { MEDIA_EXPORT_FORMATS, type MediaExportSampleFormat } from './media-export.js';

/**
 * Built-in audio deliveries an image sequence may publish beside its frames.
 *
 * BW64 is deliberately absent: that format is the ADM programme path, not an
 * ordinary companion mix. Custom FFmpeg is absent because a user-authored
 * command is not a closed, reproducible delivery choice. The list records
 * the supported companion audio formats in their stable menu order.
 */
export const PLATFORM_IMAGE_SEQUENCE_COMPANION_AUDIO_FORMATS_V1 = Object.freeze([
	'wav', 'bwf', 'aiff', 'flac', 'mp3', 'ogg-vorbis', 'opus', 'wavpack', 'mp2', 'aac-m4a',
] as const);

export type PlatformImageSequenceCompanionAudioFormatV1 =
	(typeof PLATFORM_IMAGE_SEQUENCE_COMPANION_AUDIO_FORMATS_V1)[number];

export type PlatformImageSequenceCompanionAudioSampleFormatV1 = MediaExportSampleFormat;

export interface PlatformImageSequenceCompanionAudioChoiceV1 {
	readonly formatId: PlatformImageSequenceCompanionAudioFormatV1;
	/** Null means the built-in compressed format's fixed encoder input policy. */
	readonly sampleFormat: PlatformImageSequenceCompanionAudioSampleFormatV1 | null;
}

export const DEFAULT_PLATFORM_IMAGE_SEQUENCE_COMPANION_AUDIO_V1:
	PlatformImageSequenceCompanionAudioChoiceV1 = Object.freeze({
		formatId: 'bwf',
		sampleFormat: 'int24',
	});

/** Snapshot one closed user choice; omission preserves the deterministic BWF/int24 default. */
export function snapshotPlatformImageSequenceCompanionAudioChoiceV1(
	value: unknown = DEFAULT_PLATFORM_IMAGE_SEQUENCE_COMPANION_AUDIO_V1,
): PlatformImageSequenceCompanionAudioChoiceV1 {
	const record = closedChoice(value);
	const formatId = format(record.formatId);
	const { sampleFormats: supported, defaults } = MEDIA_EXPORT_FORMATS[formatId];
	const sampleFormat = record.sampleFormat === undefined
		? defaults.sampleFormat ?? null
		: record.sampleFormat;
	if (supported.length === 0) {
		if (sampleFormat !== null) {
			throw new RangeError(`${formatId} companion audio does not expose a PCM sample format.`);
		}
		return Object.freeze({ formatId, sampleFormat: null });
	}
	if (typeof sampleFormat !== 'string'
		|| !(supported as readonly string[]).includes(sampleFormat)) {
		throw new RangeError(`${formatId} companion audio does not support ${String(sampleFormat)}.`);
	}
	return Object.freeze({
		formatId,
		sampleFormat: sampleFormat as PlatformImageSequenceCompanionAudioSampleFormatV1,
	});
}

function format(value: unknown): PlatformImageSequenceCompanionAudioFormatV1 {
	if (typeof value !== 'string'
		|| !(PLATFORM_IMAGE_SEQUENCE_COMPANION_AUDIO_FORMATS_V1 as readonly string[]).includes(value)) {
		throw new RangeError('Image-sequence companion audio must use a built-in non-ADM format.');
	}
	return value as PlatformImageSequenceCompanionAudioFormatV1;
}

function closedChoice(value: unknown): Readonly<Record<string, unknown>> {
	if (!value || typeof value !== 'object' || Array.isArray(value)
		|| (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
		throw new TypeError('Image-sequence companion audio choice must be a closed plain record.');
	}
	const record = value as Readonly<Record<string, unknown>>;
	for (const key of Reflect.ownKeys(record)) {
		if (typeof key !== 'string' || !['formatId', 'sampleFormat'].includes(key)) {
			throw new TypeError('Image-sequence companion audio choice has an unsupported field.');
		}
		const descriptor = Object.getOwnPropertyDescriptor(record, key);
		if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) {
			throw new TypeError(`Image-sequence companion audio choice.${String(key)} must be data.`);
		}
	}
	if (!Object.hasOwn(record, 'formatId')) {
		throw new TypeError('Image-sequence companion audio choice requires formatId.');
	}
	return record;
}
