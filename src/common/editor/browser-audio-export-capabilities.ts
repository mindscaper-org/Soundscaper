/* SPDX-License-Identifier: AGPL-3.0-only */

import { createMediaExportCapabilities } from './media-export.js';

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
	const baseline = createMediaExportCapabilities();
	const formats: Record<string, Readonly<{
		available: boolean;
		reason: string | null;
		missingEncoders: readonly string[];
		missingMuxers: readonly string[];
	}>> = {};
	for (const id of Object.keys(baseline.formats)) {
		const available = !['custom-ffmpeg', 'aac-m4a', 'he-aac-m4a'].includes(id) || id === 'aac-m4a' && webCodecsAac;
		formats[id] = Object.freeze({
			available,
			reason: available ? null : id === 'aac-m4a'
				? 'This browser does not provide WebCodecs AAC encoding.'
				: id === 'he-aac-m4a' ? 'HE-AAC v1 export requires the desktop app.'
				: 'Custom FFmpeg commands are intentionally unavailable in browsers.',
			missingEncoders: Object.freeze([]),
			missingMuxers: Object.freeze([]),
		});
	}
	return Object.freeze({
		profileId: 'browser-dedicated-codecs-v1',
		ffmpegAvailable: false as const,
		encoders: Object.freeze(['flac', 'lame', 'libopus', 'libvorbis', 'twolame', 'wavpack']),
		muxers: Object.freeze(['flac', 'mp2', 'mp3', 'ogg', 'opus', 'wv', ...(webCodecsAac ? ['mp4'] : [])]),
		formats: Object.freeze(formats),
	});
}
