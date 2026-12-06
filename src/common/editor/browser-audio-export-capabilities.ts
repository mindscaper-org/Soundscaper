/* SPDX-License-Identifier: AGPL-3.0-only */

import type { BrowserDedicatedAudioFormat } from './browser-dedicated-audio-codec.ts';
import { isAmrFormat, type AmrFormat } from './amr/amr-profile.ts';
import { isLegacyAudioFileFormat, type LegacyAudioFileFormat } from './legacy-audio/legacy-audio-export.ts';
import { MEDIA_EXPORT_FORMATS } from './media-export.js';

type BrowserOnlyStreamedAudioFormat = 'musepack' | 'wma' | 'ac3' | LegacyAudioFileFormat | AmrFormat;
export type BrowserAudioFileFormat = BrowserDedicatedAudioFormat | 'aac-m4a' | BrowserOnlyStreamedAudioFormat;
const FILE_ENCODERS = Object.freeze({
	flac: true, mp3: true, 'ogg-vorbis': true, opus: true, wavpack: true, mp2: true, 'aac-m4a': true,
} satisfies Record<Exclude<BrowserAudioFileFormat, BrowserOnlyStreamedAudioFormat>, true>);

export function isBrowserAudioFileFormat(format: string): format is BrowserAudioFileFormat {
	return Object.hasOwn(FILE_ENCODERS, format) || isBrowserOnlyStreamedAudioFormat(format);
}

export function isBrowserOnlyStreamedAudioFormat(format: string): format is BrowserOnlyStreamedAudioFormat {
	return format === 'musepack' || format === 'wma' || format === 'ac3' || isLegacyAudioFileFormat(format) || isAmrFormat(format);
}

export function isBrowserAudioExportFormat(descriptor: Readonly<{ id: string; backend: string }>): boolean {
	return descriptor.backend === 'native-wav' || descriptor.backend === 'native-aiff'
		|| descriptor.backend === 'sndfile' || isBrowserAudioFileFormat(descriptor.id);
}

export interface BrowserAudioCapabilities {
	readonly profileId: string;
	readonly ffmpegAvailable: false;
	readonly encoders: readonly string[];
	readonly muxers: readonly string[];
	readonly formats: Readonly<Record<string, Readonly<{
		readonly available: boolean;
		readonly reason: string | null;
		readonly missingEncoders: readonly string[];
		readonly missingMuxers: readonly string[];
	}>>>;
}

export function browserAudioCapabilities(webCodecsAac: boolean): BrowserAudioCapabilities {
	const formats: Record<string, Readonly<{
		available: boolean;
		reason: string | null;
		missingEncoders: readonly string[];
		missingMuxers: readonly string[];
	}>> = {};
	for (const descriptor of Object.values(MEDIA_EXPORT_FORMATS)) {
		const { id, label } = descriptor;
		const available = isBrowserAudioExportFormat(descriptor) && (id !== 'aac-m4a' || webCodecsAac);
		formats[id] = Object.freeze({
			available,
			reason: available ? null : id === 'aac-m4a'
				? 'This browser does not provide WebCodecs AAC encoding.'
				: id === 'custom-ffmpeg' ? 'Custom FFmpeg commands are intentionally unavailable in browsers.'
					: `${label} export requires the desktop app.`,
			missingEncoders: Object.freeze([]),
			missingMuxers: Object.freeze([]),
		});
	}
	return Object.freeze({
		profileId: 'browser-dedicated-codecs-v1',
		ffmpegAvailable: false as const,
		encoders: Object.freeze(['flac', 'lame', 'libopus', 'libvorbis', 'twolame', 'wavpack', 'wmav2', 'musepack']),
		muxers: Object.freeze(['flac', 'mp2', 'mp3', 'ogg', 'opus', 'wv', 'asf', 'mpc', ...(webCodecsAac ? ['mp4'] : [])]),
		formats: Object.freeze(formats),
	});
}
