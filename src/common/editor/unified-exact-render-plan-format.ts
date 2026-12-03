/* SPDX-License-Identifier: AGPL-3.0-only */

/** Closed container/profile normalization shared by unified render generations. */

import {
	readClosedDomainField,
	readClosedDomainRecord,
	type ClosedDomainRecord,
} from '../foundation/closed-domain-value.ts';
import type { NativeMediaV14EncodeProfileId } from './native-media-v14-native-dispatch.ts';
import { NATIVE_MEDIA_V14_VIDEO_ENCODE_PROFILE_IDS } from './native-media-v14-support.ts';
import { WMV_MIME_TYPE } from './wmv/wmv-profile.ts';
import { LEGACY_VIDEO_DELIVERIES } from './wmv/legacy-video-delivery.ts';

import { NATIVE_LEGACY_VIDEO_FORMATS, type NativeLegacyVideoContainer } from './native-legacy-video-formats.ts';

type BundledLegacyContainer = (typeof LEGACY_VIDEO_DELIVERIES)[keyof typeof LEGACY_VIDEO_DELIVERIES];
export interface UnifiedExactRenderFormat {
	readonly container: 'webm' | 'mov' | 'mxf' | 'matroska' | 'image2' | 'asf' | NativeLegacyVideoContainer['container'] | BundledLegacyContainer['container'];
	readonly extension: 'webm' | 'mov' | 'mxf' | 'mkv' | 'png' | 'tiff' | 'exr' | 'wmv' | NativeLegacyVideoContainer['extension'] | BundledLegacyContainer['extension'];
	readonly mimeType: 'video/webm' | 'video/quicktime' | 'application/mxf' | 'video/x-matroska'
		| 'image/png' | 'image/tiff' | 'image/x-exr' | typeof WMV_MIME_TYPE | NativeLegacyVideoContainer['mimeType'] | BundledLegacyContainer['mimeType'];
}

const FORMAT_FIELDS = Object.freeze(['container', 'extension', 'mimeType']);

export function normalizeUnifiedExactRenderFormat(
	value: unknown,
	version: number,
): UnifiedExactRenderFormat {
	const record = readClosedDomainRecord(value, 'unified render format', FORMAT_FIELDS);
	const container = field(record, 'container');
	const containers = version === 14 || version === 15
		? ['webm', 'mov', 'mxf', 'matroska', 'image2', ...NATIVE_LEGACY_VIDEO_FORMATS.map(({ format }) => format.container)] as const
		: version === 13 ? ['mp4', 'webm', 'asf', 'mov', ...Object.values(LEGACY_VIDEO_DELIVERIES).map(row => row.container)] as const : ['mp4', 'webm'] as const;
	if (!(containers as readonly unknown[]).includes(container)) {
		throw new RangeError('Unified render container is unsupported.');
	}
	const extension = field(record, 'extension');
	const mimeType = field(record, 'mimeType');
	const legacy = NATIVE_LEGACY_VIDEO_FORMATS.find(({ format }) => format.container === container)?.format;
	const canonical = legacy ? [legacy.extension, legacy.mimeType] : container === 'mov' ? ['mov', 'video/quicktime']
		: container === 'mp4' ? ['mp4', 'video/mp4']
			: container === 'webm' ? ['webm', 'video/webm']
				: container === 'mxf' ? ['mxf', 'application/mxf']
					: container === 'matroska' ? ['mkv', 'video/x-matroska'] : null;
	const image = container === 'image2' && (
		(extension === 'png' && mimeType === 'image/png')
		|| (extension === 'tiff' && mimeType === 'image/tiff')
		|| (extension === 'exr' && mimeType === 'image/x-exr')
	);
	const wmv = container === 'asf' && extension === 'wmv' && mimeType === WMV_MIME_TYPE;
	const bundledLegacy = version === 13 && Object.values(LEGACY_VIDEO_DELIVERIES)
		.some(row => row.container === container && row.extension === extension && row.mimeType === mimeType);
	if (!(image || wmv || bundledLegacy || (canonical !== null && extension === canonical[0] && mimeType === canonical[1]))) {
		throw new RangeError('Unified render format metadata is not canonical.');
	}
	return Object.freeze({ container, extension, mimeType }) as UnifiedExactRenderFormat;
}

export function normalizeUnifiedExactRenderDeliveryProfile(
	value: unknown,
): NativeMediaV14EncodeProfileId {
	if (typeof value !== 'string'
		|| !(NATIVE_MEDIA_V14_VIDEO_ENCODE_PROFILE_IDS as readonly string[]).includes(value)) {
		throw new RangeError('Unified V14/V15 delivery profile is outside the closed professional registry.');
	}
	return value as NativeMediaV14EncodeProfileId;
}

function field(record: ClosedDomainRecord, key: string): unknown {
	return readClosedDomainField(record, key, 'unified render format');
}
