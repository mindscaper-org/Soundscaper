/* SPDX-License-Identifier: AGPL-3.0-only */

import { EXPORT_CODEC_OPTION_COPY } from '../../i18n/export-codec-option-copy.ts';

const LABELS: Readonly<Record<string, keyof typeof EXPORT_CODEC_OPTION_COPY>> = {
	int8: 'sampleFormatPcmSigned8', alaw: 'sampleFormatAlaw', ulaw: 'sampleFormatMulaw',
	float64: 'sampleFormatFloat64', imaAdpcm: 'sampleFormatAdpcmIma', msAdpcm: 'sampleFormatAdpcmMs', gsm610: 'sampleFormatGsm',
};
const SIZED_LABELS: Readonly<Record<string, keyof typeof EXPORT_CODEC_OPTION_COPY>> = {
	alac: 'sampleFormatAlac', dpcm: 'sampleFormatDpcm', dwvw: 'sampleFormatDelta', nms: 'sampleFormatNms',
};

export function sndfileSampleFormatLabel(format: string, copy: Readonly<Record<string, string>>): string | undefined {
	if (format === 'vox') return copy.rawVoxAdpcm ?? 'Dialogic VOX ADPCM';
	if (format === 'g721') return 'G.721 ADPCM';
	if (format === 'g72324' || format === 'g72340') return `G.723 ADPCM (${format.slice(4)} kbps)`;
	const key = LABELS[format] ?? SIZED_LABELS[format.replace(/\d+$/u, '')];
	return key ? (copy[key] ?? EXPORT_CODEC_OPTION_COPY[key]).replace('{bits}', format.replace(/\D/gu, '')) : undefined;
}
