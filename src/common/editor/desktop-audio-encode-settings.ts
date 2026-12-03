/* SPDX-License-Identifier: AGPL-3.0-only */

import type { DesktopAudioCodecFormat, DesktopAudioEncodeRequest } from '../../../desktop/desktop-audio-codec-operation-contract.ts';
import { normalizeMediaExportSettings } from './media-export.js';
import type { DesktopAudioCodecRuntimeSettings, NormalizedMediaSettings } from './desktop-audio-codec-runtime.ts';
import { mp3CodecRateSettings, opusCodecRateSettings } from './media-export-codec-rate.js';

export interface DesktopAudioEncodingFields {
	readonly compressionLevel?: unknown;
	readonly bitDepth?: unknown;
	readonly sampleFormat?: unknown;
	readonly quality?: unknown;
	readonly bitRate?: unknown;
	readonly bitRateMode?: unknown;
	readonly bitRatePreset?: unknown;
	readonly vbrQuality?: unknown;
	readonly averageBitRate?: unknown;
	readonly vbrMode?: unknown;
}

/** Project the delivery settings onto the exact tuple checked by the codec contract. */
export function encodeDesktopAudioSettings(format: DesktopAudioCodecFormat, media: DesktopAudioEncodingFields,
): DesktopAudioEncodeRequest['settings'] {
	if (format === 'flac') {
		const bitDepth = Number(media.bitDepth);
		if ((bitDepth !== 16 && bitDepth !== 24) || media.sampleFormat !== `int${bitDepth}`) {
			throw new TypeError('The planned desktop FLAC PCM format is invalid.');
		}
		return Object.freeze({ compressionLevel: Number(media.compressionLevel), bitDepth });
	}
	if (format === 'wavpack') return Object.freeze({ compressionLevel: Number(media.compressionLevel) });
	if (format === 'ogg-vorbis') return Object.freeze({ quality: Number(media.quality) });
	if (format === 'mp3') return mp3CodecRateSettings(media);
	if (format === 'opus') return opusCodecRateSettings(media);
	return Object.freeze({ bitrateKbps: Number(media.bitRate) });
}

export function normalizeDesktopAudioEncoding(format: DesktopAudioCodecFormat, settings: DesktopAudioCodecRuntimeSettings,
	input: Readonly<{ channelCount: number; sampleRate: number }>,
): NormalizedMediaSettings {
	// Desktop queries the broker for the normalized tuple before encoding.
	return normalizeMediaExportSettings(format, { ...settings, capabilities: undefined,
		inputChannelCount: input.channelCount, sampleRate: settings.sampleRate ?? input.sampleRate }) as NormalizedMediaSettings;
}
