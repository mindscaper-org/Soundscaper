/* SPDX-License-Identifier: AGPL-3.0-only */

const importFormats = [
	'aac', 'amr', 'ac3', 'eac3', 'dts', 'mlp', 'truehd', 'mpeg-audio',
	'atrac-aea', 'atrac-wav', 'atrac-oma', 'aptx', 'aptx-hd',
	'g722', 'g723-1', 'g726', 'g726le', 'g729', 'wma-pro', 'voice-wav',
] as const;
export type LegacyAudioImportFormat = typeof importFormats[number];

const exportFormats = [
	'eac3', 'mlp', 'truehd', 'dts', 'aptx', 'aptx-hd', 'g722', 'g723-1', 'g726', 'g726le',
	'mp2', 'ac3', 'aac',
] as const;
export type G711WaveFormat = 'g711-alaw' | 'g711-mulaw';
export type LegacyAudioExportFormat = typeof exportFormats[number] | G711WaveFormat;

interface ExportProfile {
	readonly sampleRates: readonly number[];
	readonly channelCounts: readonly number[];
	bitrateKbps(channelCount: number, sampleRate: number): readonly number[];
}

const mpegRates = [32000, 44100, 48000];
const surround = [1, 2, 6];
const stereo = [1, 2];
const dolby: ExportProfile = {
	sampleRates: mpegRates, channelCounts: surround,
	bitrateKbps: channels => [channels === 6 ? 448 : channels === 2 ? 192 : 96],
};
const lossless: ExportProfile = { sampleRates: [48000, 96000], channelCounts: stereo, bitrateKbps: () => [0] };
const narrowband = [8000];
const g726: ExportProfile = { sampleRates: narrowband, channelCounts: [1], bitrateKbps: () => [32] };
const g711: ExportProfile = { sampleRates: narrowband, channelCounts: [1], bitrateKbps: () => [64] };
const profiles: Record<LegacyAudioExportFormat, ExportProfile> = {
	eac3: dolby,
	mlp: lossless,
	truehd: lossless,
	dts: { sampleRates: [48000], channelCounts: surround, bitrateKbps: () => [768] },
	aptx: { sampleRates: [48000], channelCounts: [2], bitrateKbps: () => [192] },
	'aptx-hd': { sampleRates: [48000], channelCounts: [2], bitrateKbps: () => [288] },
	g722: { sampleRates: [16000], channelCounts: [1], bitrateKbps: () => [64] },
	'g723-1': { sampleRates: narrowband, channelCounts: [1], bitrateKbps: () => [6.3] },
	'g711-alaw': g711,
	'g711-mulaw': g711,
	g726,
	g726le: g726,
	mp2: {
		sampleRates: [...mpegRates, 16000, 22050, 24000], channelCounts: stereo,
		bitrateKbps: (_channels, sampleRate) => sampleRate < 32000
			? [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
			: [32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
	},
	ac3: dolby,
	aac: { sampleRates: mpegRates, channelCounts: stereo, bitrateKbps: () => [64, 96, 128, 160, 192] },
};

export function legacyAudioImportFormatId(format: LegacyAudioImportFormat): number {
	return importFormats.indexOf(format) + 1;
}

export function legacyAudioExportFormatId(format: LegacyAudioExportFormat): number {
	return exportFormats.findIndex(candidate => candidate === format) + 1;
}

export function isLegacyAudioExportFormat(format: string): format is LegacyAudioExportFormat {
	return Object.hasOwn(profiles, format);
}

export function legacyAudioExportProfile(format: LegacyAudioExportFormat): ExportProfile {
	return profiles[format];
}

export function validateLegacyAudioExportProfile(
	format: LegacyAudioExportFormat, sampleRate: number, channelCount: number, bitrateKbps: number,
): void {
	const profile = legacyAudioExportProfile(format);
	if (!profile?.sampleRates.includes(sampleRate) || !profile.channelCounts.includes(channelCount)
		|| !profile.bitrateKbps(channelCount, sampleRate).includes(bitrateKbps)) {
		throw new RangeError('Unsupported settings for the built-in audio encoder.');
	}
}
