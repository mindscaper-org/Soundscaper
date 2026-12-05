/* SPDX-License-Identifier: AGPL-3.0-only */

export const SD2_EXPORT_PROFILE = Object.freeze({
	id: 'sd2',
	label: 'Sound Designer II (SD2)',
	backend: 'desktop-sd2',
	container: 'Sound Designer II',
	codec: 'PCM',
	extension: 'sd2',
	mimeType: 'audio/x-sd2',
	lossless: true,
	sampleFormats: Object.freeze(['int16', 'int24'] as const),
	defaults: Object.freeze({ sampleFormat: 'int24' }),
});

export function isSd2ExportSampleFormat(value: unknown): value is 'int16' | 'int24' {
	return value === 'int16' || value === 'int24';
}
