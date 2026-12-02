/* SPDX-License-Identifier: AGPL-3.0-only */

export type AmrFormat = 'amr-nb' | 'amr-wb';

const PROFILES = Object.freeze({
	'amr-nb': Object.freeze({
		label: 'AMR-NB', extension: 'amr', mimeType: 'audio/amr', sampleRates: [8_000] as const,
		bitrates: [4.75, 5.15, 5.9, 6.7, 7.4, 7.95, 10.2, 12.2] as const, defaultBitrate: 12.2,
	}),
	'amr-wb': Object.freeze({
		label: 'AMR-WB', extension: 'awb', mimeType: 'audio/amr-wb', sampleRates: [16_000] as const,
		bitrates: [6.6, 8.85, 12.65, 14.25, 15.85, 18.25, 19.85, 23.05, 23.85] as const, defaultBitrate: 23.85,
	}),
});

export function isAmrFormat(format: string): format is AmrFormat {
	return format === 'amr-nb' || format === 'amr-wb';
}

export function amrProfile(format: AmrFormat): {
	readonly label: string;
	readonly extension: string;
	readonly mimeType: string;
	readonly sampleRates: readonly [number];
	readonly bitrates: readonly number[];
	readonly defaultBitrate: number;
} {
	return PROFILES[format];
}
