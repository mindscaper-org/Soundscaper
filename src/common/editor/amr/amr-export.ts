/* SPDX-License-Identifier: AGPL-3.0-only */
import { amrProfile, type AmrFormat } from './amr-profile.ts';

export const AMR_EXPORT_FORMATS = Object.freeze({
	'amr-nb': amrExportDescriptor('amr-nb', 'libopencore_amrnb'),
	'amr-wb': amrExportDescriptor('amr-wb', 'libvo_amrwbenc'),
});

function amrExportDescriptor(format: AmrFormat, encoder: string) {
	const { label, extension, mimeType, defaultBitrate } = amrProfile(format);
	return { id: format, label, backend: 'ffmpeg', extension, mimeType, container: label, codec: encoder,
		lossless: false, maximumChannels: 1, sampleFormats: [], defaults: { bitRate: defaultBitrate },
		requiredEncoders: [encoder], requiredMuxers: [['amr']] };
}

export function normalizeAmrExportBitrate(format: AmrFormat, sampleRate: number, value: unknown): number {
	const { label, sampleRates: [nativeRate], bitrates, defaultBitrate } = amrProfile(format);
	if (sampleRate !== nativeRate) throw new RangeError(`${label} export requires ${nativeRate} Hz.`);
	const bitrate = Number(value ?? defaultBitrate);
	if (!bitrates.includes(bitrate)) throw new RangeError(`${label} bitrate is unsupported.`);
	return bitrate;
}
