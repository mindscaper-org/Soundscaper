/* SPDX-License-Identifier: AGPL-3.0-only */

/**
 * The value tables and range checks export settings are admitted against.
 *
 * They sit beside the format registry rather than inside it because the
 * per-codec settings modules need the same checks, and importing them back out
 * of the registry would make the registry depend on its own consumers.
 */

import { WMA_DEFAULT_BITRATE, WMA_EXPORT_BITRATES, WMA_MIME_TYPE } from './wma/wma-export-profile.ts';

import { aacLcEncodeBitrates, HE_AAC_BITRATES, HE_AAC_DEFAULT_BITRATE } from './aac-export-profile.ts';

export const AC3_EXPORT_DESCRIPTOR = {
	id: 'ac3', label: 'AC-3', backend: 'ffmpeg', extension: 'ac3', mimeType: 'audio/ac3',
	container: 'AC-3', codec: 'ac3', lossless: false, maximumChannels: 6,
	sampleFormats: [], defaults: {}, requiredEncoders: ['ac3'], requiredMuxers: [['ac3']],
};

export const AAC_LC_EXPORT_DESCRIPTOR = {
	id: 'aac-m4a', label: 'AAC / M4A', backend: 'ffmpeg', extension: 'm4a', mimeType: 'audio/mp4',
	container: 'M4A', codec: 'aac', lossless: false, maximumChannels: 8,
	sampleFormats: [], defaults: { bitRate: 192 },
	requiredEncoders: ['aac'], requiredMuxers: [['ipod', 'mp4']],
};

export const HE_AAC_EXPORT_DESCRIPTOR = {
	id: 'he-aac-m4a', label: 'HE-AAC v1 / M4A', backend: 'ffmpeg', extension: 'm4a', mimeType: 'audio/mp4',
	container: 'M4A', codec: 'aac', lossless: false, maximumChannels: 2,
	sampleFormats: [], defaults: { bitRate: HE_AAC_DEFAULT_BITRATE },
	requiredEncoders: [], requiredMuxers: [],
};

export const WMA_EXPORT_DESCRIPTOR = {
	id: 'wma', label: 'WMA Standard', backend: 'ffmpeg', extension: 'wma', mimeType: WMA_MIME_TYPE,
	container: 'ASF', codec: 'wmav2', lossless: false, maximumChannels: 2,
	sampleFormats: [], defaults: { bitRate: WMA_DEFAULT_BITRATE },
	requiredEncoders: [], requiredMuxers: [],
};

/** The bit rates each compressed format offers, in kbps. */
export const BIT_RATES = Object.freeze({
	mp3: [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
	opus: [16, 24, 32, 48, 64, 80, 96, 112, 128, 160, 192, 256, 320],
	mp2: [32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
	wma: WMA_EXPORT_BITRATES,
	'aac-m4a': aacLcEncodeBitrates(),
	'he-aac-m4a': HE_AAC_BITRATES,
});

export function integerInRange(value, minimum, maximum, name) {
	const number = Number(value);
	if (!Number.isSafeInteger(number) || number < minimum || number > maximum) throw new RangeError(`${name} must be an integer from ${minimum} to ${maximum}.`);
	return number;
}

export function numberInRange(value, minimum, maximum, name) {
	const number = Number(value);
	if (!Number.isFinite(number) || number < minimum || number > maximum) throw new RangeError(`${name} must be from ${minimum} to ${maximum}.`);
	return number;
}

export function allowedNumber(value, allowed, name) {
	const number = Number(value);
	if (!allowed.includes(number)) throw new RangeError(`${name} must be one of ${allowed.join(', ')} kbps.`);
	return number;
}

export function requestedMediaChannelMapping(mapping, channelCount, inputChannelCount) {
	if (mapping != null || channelCount == null) return mapping;
	const requestedChannelCount = Number(channelCount);
	if (requestedChannelCount === inputChannelCount) return 'preserve';
	if (requestedChannelCount === 1) return 'mono';
	if (requestedChannelCount === 2) return 'stereo';
	throw new RangeError('A custom channel mapping is required for this output channel count.');
}
