/* SPDX-License-Identifier: AGPL-3.0-only */

/** Closed menu intent for selected-baseline pathless import and native delivery. */

import {
	NATIVE_MEDIA_IMAGE_SEQUENCE_MAXIMUM_RATE_TERM,
	type NativeMediaImageSequenceRateV1,
} from '../common/editor/native-media-image-sequence.ts';
import {
	nativeMediaV14EncodeDispatch,
	type NativeMediaV14EncodeProfileId,
} from '../common/editor/native-media-v14-native-dispatch.ts';
import type { UnifiedExactRenderPlanV14 } from '../common/editor/unified-exact-render-plan.ts';
import type { VideoDeliveryQuality } from '../common/editor/video-delivery-quality.ts';

import {
	findNativeLegacyVideoFormat,
	nativeLegacyVideoFormatForProfile,
	type NativeLegacyVideoFormat,
} from '../common/editor/native-legacy-video-formats.ts';

export const FRAMESCAPER_NATIVE_WEBM_CODECS = Object.freeze(['vp8', 'vp9', 'vp9-alpha', 'av1'] as const);
export type FramescaperNativeWebmCodec = (typeof FRAMESCAPER_NATIVE_WEBM_CODECS)[number];

export interface FramescaperNativeImageSequenceImportRequestNativeMedia {
	readonly frameRate: NativeMediaImageSequenceRateV1;
}

export const FRAMESCAPER_NATIVE_MEDIA_IMAGE_SEQUENCE_EXPORT_FORMATS = Object.freeze([
	'png', 'tiff', 'openexr',
] as const);

export type FramescaperNativeMediaImageSequenceExportFormat =
	(typeof FRAMESCAPER_NATIVE_MEDIA_IMAGE_SEQUENCE_EXPORT_FORMATS)[number];

export type FramescaperNativeMediaImageSequenceEncodeProfile =
	| 'encode-png-sequence' | 'encode-tiff-sequence' | 'encode-openexr-sequence';

export type FramescaperNativeRenderDeliveryRequestNativeMedia =
	| Readonly<{ readonly kind: 'encoded-mov' }>
	| Readonly<{ readonly kind: 'encoded-legacy-video'; readonly format: NativeLegacyVideoFormat['id'] }>
	| Readonly<{ readonly kind: 'encoded-webm'; readonly codec: FramescaperNativeWebmCodec;
		readonly quality: VideoDeliveryQuality }>
	| Readonly<{
		readonly kind: 'image-sequence';
		readonly format: FramescaperNativeMediaImageSequenceExportFormat;
		readonly frameRate: NativeMediaImageSequenceRateV1;
		readonly preserveAlpha: true;
	}>;

export interface FramescaperNativeMediaImageSequenceDeliveryDescriptor {
	readonly format: FramescaperNativeMediaImageSequenceExportFormat;
	readonly profile: FramescaperNativeMediaImageSequenceEncodeProfile;
	readonly extension: 'png' | 'tiff' | 'exr';
	readonly mimeType: 'image/png' | 'image/tiff' | 'image/x-exr';
}

const IMAGE_SEQUENCE_DESCRIPTORS: Readonly<Record<
	FramescaperNativeMediaImageSequenceExportFormat,
	FramescaperNativeMediaImageSequenceDeliveryDescriptor
>> = Object.freeze({
	png: descriptor('png', 'encode-png-sequence', 'png', 'image/png'),
	tiff: descriptor('tiff', 'encode-tiff-sequence', 'tiff', 'image/tiff'),
	openexr: descriptor('openexr', 'encode-openexr-sequence', 'exr', 'image/x-exr'),
});

export function snapshotFramescaperNativeImageSequenceImportRequestNativeMedia(
	value: unknown,
): FramescaperNativeImageSequenceImportRequestNativeMedia {
	const request = exactRecord(value, ['frameRate'], 'user-selected nativeMedia image-sequence import request');
	return Object.freeze({
		frameRate: exactRate(request.frameRate, 'user-selected image-sequence frame rate'),
	});
}

/** Undefined is the historical encoded MOV action and remains its exact default. */
export function snapshotFramescaperNativeRenderDeliveryRequestNativeMedia(
	value: unknown,
): FramescaperNativeRenderDeliveryRequestNativeMedia {
	if (value === undefined) return Object.freeze({ kind: 'encoded-mov' as const });
	const candidate = exactRecord(value, undefined, 'selected nativeMedia native delivery request');
	const kind = ownData(candidate, 'kind', 'selected nativeMedia native delivery request');
	if (kind === 'encoded-mov') {
		exactFields(candidate, ['kind'], 'selected nativeMedia MOV delivery request');
		return Object.freeze({ kind: 'encoded-mov' as const });
	}
	if (kind === 'encoded-webm') {
		exactFields(candidate, ['kind', 'codec', 'quality'], 'native WebM delivery request');
		const codec = FRAMESCAPER_NATIVE_WEBM_CODECS.find((value) => value === candidate.codec);
		const quality = candidate.quality;
		if (!codec || (quality !== 'draft' && quality !== 'balanced' && quality !== 'high')) {
			throw new RangeError('The native WebM codec or quality is unsupported.');
		}
		return Object.freeze({ kind, codec, quality });
	}
	if (kind === 'encoded-legacy-video') {
		exactFields(candidate, ['kind', 'format'], 'native legacy video delivery request');
		const format = findNativeLegacyVideoFormat(candidate.format);
		if (!format) throw new RangeError('The native legacy video format is unsupported.');
		return Object.freeze({ kind, format: format.id });
	}
	if (kind !== 'image-sequence') {
		throw new RangeError('The selected nativeMedia native delivery format is unsupported.');
	}
	exactFields(
		candidate, ['kind', 'format', 'frameRate', 'preserveAlpha'],
		'selected nativeMedia image-sequence delivery request',
	);
	const format = imageSequenceFormat(candidate.format);
	if (candidate.preserveAlpha !== true) {
		throw new RangeError('Selected nativeMedia image-sequence delivery must preserve alpha.');
	}
	const frameRate = exactRate(candidate.frameRate, 'image-sequence delivery frame rate');
	const descriptor = framescaperNativeMediaImageSequenceDeliveryDescriptor(format);
	const dispatch = nativeMediaV14EncodeDispatch(descriptor.profile);
	if (!dispatch.imageSequence || !dispatch.supportsAlpha || dispatch.audioEncoder !== null
		|| dispatch.atomicPublication !== 'exclusive-frame-directory-rename') {
		throw new Error('The selected nativeMedia image-sequence profile lost its alpha output-tree authority.');
	}
	return Object.freeze({ kind: 'image-sequence' as const, format, frameRate, preserveAlpha: true });
}

function ownData(
	record: Readonly<Record<string, unknown>>,
	field: string,
	name: string,
): unknown {
	const property = Object.getOwnPropertyDescriptor(record, field);
	if (!property?.enumerable || !Object.hasOwn(property, 'value')) {
		throw new TypeError(`${name}.${field} must be an own enumerable data property.`);
	}
	return property.value;
}

export function framescaperNativeMediaNativeDeliveryProfile(
	delivery: FramescaperNativeRenderDeliveryRequestNativeMedia,
): NativeMediaV14EncodeProfileId {
	if (delivery.kind === 'encoded-mov') return 'encode-mov-prores-422-hq';
	if (delivery.kind === 'encoded-webm') return `encode-webm-${delivery.codec}`;
	if (delivery.kind === 'encoded-legacy-video') return findNativeLegacyVideoFormat(delivery.format)!.profile;
	return framescaperNativeMediaImageSequenceDeliveryDescriptor(delivery.format).profile;
}

export function framescaperNativeMediaImageSequenceDeliveryDescriptor(
	format: FramescaperNativeMediaImageSequenceExportFormat,
): FramescaperNativeMediaImageSequenceDeliveryDescriptor {
	const row = IMAGE_SEQUENCE_DESCRIPTORS[format];
	if (!row) throw new RangeError('The selected nativeMedia image-sequence output format is unsupported.');
	return row;
}

/** Reconstruct only a selected menu delivery from an already normalized V14 plan. */
export function framescaperNativeRenderDeliveryRequestFromPlanNativeMedia(
	plan: UnifiedExactRenderPlanV14,
): FramescaperNativeRenderDeliveryRequestNativeMedia {
	if (plan.deliveryProfile === 'encode-mov-prores-422-hq') {
		return Object.freeze({ kind: 'encoded-mov' as const });
	}
	const codec = FRAMESCAPER_NATIVE_WEBM_CODECS.find((value) => `encode-webm-${value}` === plan.deliveryProfile);
	if (codec) return Object.freeze({ kind: 'encoded-webm', codec, quality: plan.output.quality });
	const legacy = nativeLegacyVideoFormatForProfile(plan.deliveryProfile);
	if (legacy) return Object.freeze({ kind: 'encoded-legacy-video', format: legacy.id });
	const descriptor = Object.values(IMAGE_SEQUENCE_DESCRIPTORS)
		.find(({ profile }) => profile === plan.deliveryProfile);
	if (!descriptor) throw new RangeError('The V14 plan is not a selected nativeMedia native delivery.');
	return snapshotFramescaperNativeRenderDeliveryRequestNativeMedia({
		kind: 'image-sequence', format: descriptor.format,
		frameRate: plan.output.frameRate, preserveAlpha: true,
	});
}

function descriptor(
	format: FramescaperNativeMediaImageSequenceExportFormat,
	profile: FramescaperNativeMediaImageSequenceEncodeProfile,
	extension: FramescaperNativeMediaImageSequenceDeliveryDescriptor['extension'],
	mimeType: FramescaperNativeMediaImageSequenceDeliveryDescriptor['mimeType'],
): FramescaperNativeMediaImageSequenceDeliveryDescriptor {
	return Object.freeze({ format, profile, extension, mimeType });
}

function imageSequenceFormat(value: unknown): FramescaperNativeMediaImageSequenceExportFormat {
	if (typeof value !== 'string'
		|| !(FRAMESCAPER_NATIVE_MEDIA_IMAGE_SEQUENCE_EXPORT_FORMATS as readonly string[]).includes(value)) {
		throw new RangeError('The selected nativeMedia image-sequence output format is unsupported.');
	}
	return value as FramescaperNativeMediaImageSequenceExportFormat;
}

function exactRate(
	value: unknown,
	name: string,
): NativeMediaImageSequenceRateV1 {
	const rate = exactRecord(value, ['num', 'den'], name);
	if (!Number.isSafeInteger(rate.num) || Number(rate.num) < 1
		|| Number(rate.num) > NATIVE_MEDIA_IMAGE_SEQUENCE_MAXIMUM_RATE_TERM
		|| !Number.isSafeInteger(rate.den) || Number(rate.den) < 1
		|| Number(rate.den) > NATIVE_MEDIA_IMAGE_SEQUENCE_MAXIMUM_RATE_TERM
		|| gcd(Number(rate.num), Number(rate.den)) !== 1) {
		throw new TypeError(`${name} must be an exact reduced rational.`);
	}
	return Object.freeze({ num: Number(rate.num), den: Number(rate.den) });
}

function gcd(left: number, right: number): number {
	while (right !== 0) [left, right] = [right, left % right];
	return left;
}

function exactRecord(
	value: unknown,
	fields: readonly string[] | undefined,
	name: string,
): Readonly<Record<string, unknown>> {
	if (!value || typeof value !== 'object' || Array.isArray(value)
		|| (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
		throw new TypeError(`${name} must be a closed plain data record.`);
	}
	const record = value as Readonly<Record<string, unknown>>;
	if (fields) exactFields(record, fields, name);
	return record;
}

function exactFields(
	record: Readonly<Record<string, unknown>>,
	fields: readonly string[],
	name: string,
): void {
	const keys = Reflect.ownKeys(record);
	if (keys.length !== fields.length || keys.some((key) => typeof key !== 'string'
		|| !fields.includes(key))) {
		throw new TypeError(`${name} has an invalid closed shape.`);
	}
	for (const field of fields) {
		const property = Object.getOwnPropertyDescriptor(record, field);
		if (!property?.enumerable || !Object.hasOwn(property, 'value')) {
			throw new TypeError(`${name}.${field} must be an own enumerable data property.`);
		}
	}
}
