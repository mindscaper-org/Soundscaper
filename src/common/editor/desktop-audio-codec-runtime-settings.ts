/* SPDX-License-Identifier: AGPL-3.0-only */

import type { FileSizeWarningOptions } from './controller/shared/file-size-warning.ts';
import type { EmbeddedExportChapter } from './export-embedded-chapters.ts';

export interface DesktopAudioCodecRuntimeSettings extends FileSizeWarningOptions {
	readonly format?: string; readonly backend?: string; readonly extension?: string; readonly mimeType?: string;
	readonly capabilities?: unknown; readonly sampleRate?: number; readonly inputChannelCount?: number; readonly channelCount?: number;
	readonly channelMapping?: unknown;
	readonly sampleFormat?: string; readonly bitDepth?: number;
	readonly floatingPoint?: boolean;
	readonly dither?: unknown;
	readonly metadata?: Readonly<Record<string, unknown>>;
	readonly embeddedChapters?: readonly EmbeddedExportChapter[];
	readonly compressionLevel?: number; readonly quality?: number; readonly bitRate?: number;
	readonly bitRateMode?: string; readonly bitRatePreset?: number; readonly averageBitRate?: number;
	readonly vbrQuality?: number; readonly vbrMode?: string;
	readonly applyDither?: boolean;
	readonly maximumOutputBytes?: number; readonly maximumOutputChunkBytes?: number;
	readonly signal?: AbortSignal;
	readonly assertCurrent?: () => void; readonly onProgress?: (value: number) => void;
}

const ENCODE_SETTING_FIELDS = new Set<string>([
	'format', 'backend', 'extension', 'mimeType', 'capabilities', 'sampleRate',
	'inputChannelCount', 'channelCount', 'channelMapping',
	'sampleFormat', 'bitDepth', 'floatingPoint', 'dither', 'metadata', 'embeddedChapters',
	'compressionLevel', 'quality', 'bitRate', 'bitRateMode', 'bitRatePreset', 'averageBitRate', 'vbrQuality', 'vbrMode',
	'applyDither', 'maximumOutputBytes',
	'maximumOutputChunkBytes', 'signal', 'assertCurrent', 'onProgress', 'confirmFileSizeWarning',
]);
const DECODE_SETTING_FIELDS = new Set<string>([
	'format', 'sampleRate', 'channelCount', 'maximumOutputBytes', 'signal',
]);

export function readDesktopAudioCodecRuntimeSettings(value: unknown, operation: 'encode' | 'decode'): DesktopAudioCodecRuntimeSettings {
	const permitted = operation === 'encode' ? ENCODE_SETTING_FIELDS : DECODE_SETTING_FIELDS;
	if (!value || typeof value !== 'object' || Array.isArray(value)
		|| Object.getPrototypeOf(value) !== Object.prototype) {
		throw new TypeError(`Desktop audio ${operation} settings must be a plain record.`);
	}
	const result: Record<string, unknown> = {};
	for (const key of Reflect.ownKeys(value)) {
		if (typeof key !== 'string' || !permitted.has(key)) {
			throw new TypeError(`Desktop audio ${operation} settings contain an unsupported field.`);
		}
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (!descriptor || !Object.hasOwn(descriptor, 'value')) {
			throw new TypeError(`Desktop audio ${operation} settings must contain only data properties.`);
		}
		result[key] = descriptor.value;
	}
	if (result.signal !== undefined && !(result.signal instanceof AbortSignal)) {
		throw new TypeError(`Desktop audio ${operation} signal must be an AbortSignal.`);
	}
	if (result.assertCurrent !== undefined && typeof result.assertCurrent !== 'function') {
		throw new TypeError('Desktop audio encode assertCurrent must be a function.');
	}
	if (result.confirmFileSizeWarning !== undefined && typeof result.confirmFileSizeWarning !== 'function') {
		throw new TypeError('Desktop audio encode confirmFileSizeWarning must be a function.');
	}
	return Object.freeze(result) as DesktopAudioCodecRuntimeSettings;
}
