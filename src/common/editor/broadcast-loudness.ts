/* SPDX-License-Identifier: AGPL-3.0-only */

import { createFixedWeightEbuR128Meter } from './ebu-r128.js';
import { type BextMetadataInput, bextLoudnessOrNull } from './broadcast-wave.ts';

export interface BextLoudnessMeasurementOptions {
	readonly channelWeights?: readonly number[];
}

export function measureBextLoudness(
	channels: readonly Float32Array[],
	sampleRate: number,
	options: BextLoudnessMeasurementOptions = {},
): Readonly<Pick<BextMetadataInput, 'loudnessValue' | 'loudnessRange' | 'maxTruePeakLevel' | 'maxMomentaryLoudness' | 'maxShortTermLoudness'>> {
	return bextLoudnessFields(measureProgrammeLoudness(channels, sampleRate, options));
}

export function measureProgrammeLoudness(
	channels: readonly Float32Array[], sampleRate: number, options: BextLoudnessMeasurementOptions = {},
) {
	const meter = createFixedWeightEbuR128Meter({
		sampleRate,
		channelCount: channels.length,
		exactProgrammeFrames: channels[0]?.length ?? 0,
		channelWeights: options.channelWeights,
		running: true,
	});
	meter.push(channels);
	return meter.snapshot({ finishTruePeak: true, finishLoudness: true }).loudness;
}

export function bextLoudnessFields(value: ReturnType<typeof measureProgrammeLoudness>) {
	// The meter answers in its own range, which is wider than the chunk's: it
	// floors true peak at -120 dBTP and gates nothing off momentary loudness, so
	// a silent or near-silent programme reports numbers no BEXT field can hold.
	// Those are captured as not measured, because that is what they are.
	return Object.freeze({
		loudnessValue: bextLoudnessOrNull(value.integratedLufs, 'loudnessValue'),
		loudnessRange: bextLoudnessOrNull(value.loudnessRangeLu, 'loudnessRange'),
		maxTruePeakLevel: bextLoudnessOrNull(value.maximumTruePeakDbtp, 'maxTruePeakLevel'),
		maxMomentaryLoudness: bextLoudnessOrNull(value.maximumMomentaryLufs, 'maxMomentaryLoudness'),
		maxShortTermLoudness: bextLoudnessOrNull(value.maximumShortTermLufs, 'maxShortTermLoudness'),
	});
}
