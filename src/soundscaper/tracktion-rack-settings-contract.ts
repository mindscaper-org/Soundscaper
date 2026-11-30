/* SPDX-License-Identifier: AGPL-3.0-only */

import { AUDACITY_EFFECT_DEFINITIONS, normalizeAudacityEffectParams } from '../common/editor/audacity-effects/manifest.js';
import { audacityLiveEffectLatencyFrames } from '../common/editor/audacity-effects/live-capabilities.js';
import type { DynamicsAnalysisWindow } from '../common/editor/engine/dynamics-analysis-telemetry.ts';
import { AUTO_TUNE_EFFECT_DEFINITION, AUTO_TUNE_KEYS, normalizeAutoTuneParams } from '../common/editor/first-party-effects/auto-tune/definition.ts';
import { DEESSER_EFFECT_DEFINITION, isBandDynamicsEffect, MULTIBAND_COMPRESSOR_EFFECT_DEFINITION,
	SAVED_COMPRESSOR_EFFECT_DEFINITION, SAVED_LIMITER_EFFECT_DEFINITION,
	normalizeBandDynamicsParams } from '../common/editor/first-party-effects/dynamics/definition.ts';
import { HUM_REMOVAL_EFFECT_DEFINITION, normalizeHumRemovalParams } from '../common/editor/first-party-effects/hum-removal/definition.ts';
import { normalizeStandardDelayParams, STANDARD_DELAY_EFFECT_DEFINITION, standardDelayLatencyFrames, standardDelayTailSeconds } from '../common/editor/first-party-effects/standard/delay-definition.ts';
import { normalizeStandardModulationParams, STANDARD_MODULATION_EFFECT_DEFINITIONS } from '../common/editor/first-party-effects/standard/modulation-definition.ts';
import { NOISE_GATE_EFFECT_DEFINITION, normalizeNoiseGateParams } from '../common/editor/first-party-effects/standard/noise-gate-definition.ts';
import { REVERB_EFFECT_DEFINITION } from '../common/editor/first-party-effects/reverb/definition.ts';
import { readClosedDomainField, readClosedDomainRecord } from '../common/foundation/closed-domain-value.ts';
import { tracktionAutomationToken } from './tracktion-automation-contract.ts';

export const tracktionRackPluginTypes = {
	'noise-gate': 'soundscaperGate',
	'auto-tune': 'soundscaperAutoTune',
	'multi-tap-delay': 'soundscaperMultiTapDelay',
	deesser: 'soundscaperDeesser',
	'multiband-compressor': 'soundscaperMultibandCompressor',
	compressor: 'soundscaperSavedCompressor',
	limiter: 'soundscaperSavedLimiter',
	reverb: 'soundscaperRoomReverb',
	vocoder: 'soundscaperVocoder',
	'hum-removal': 'soundscaperHumRemoval',
	'audacity-auto-duck': 'soundscaperAutoDuck',
	'audacity-bass-treble': 'soundscaperBassTreble',
	'audacity-classic-filters': 'soundscaperClassicFilter',
	'audacity-click-removal': 'soundscaperClickRemoval',
	'audacity-compressor': 'soundscaperAudacityCompressor',
	'audacity-filter-curve-eq': 'soundscaperFilterCurveEq',
	'audacity-graphic-eq': 'soundscaperGraphicEq',
	'audacity-limiter': 'soundscaperAudacityLimiter',
	'audacity-noise-reduction': 'soundscaperNoiseReduction',
	'audacity-phaser': 'soundscaperAudacityPhaser',
	'audacity-reverb': 'soundscaperAudacityReverb',
	'audacity-wahwah': 'soundscaperWahwah',
	'audacity-distortion': 'soundscaperDistortion',
} as const;

export type TracktionRackSettingsType = keyof typeof tracktionRackPluginTypes;
export type TracktionCompressorControl = Exclude<keyof typeof SAVED_COMPRESSOR_EFFECT_DEFINITION.ranges, 'makeupGain'>;
export const tracktionCompressorCurveTags = {
	threshold: 'SOUNDSCAPERTHRESHOLD', knee: 'SOUNDSCAPERKNEE', ratio: 'SOUNDSCAPERRATIO',
	attack: 'SOUNDSCAPERATTACK', release: 'SOUNDSCAPERRELEASE',
} as const satisfies Record<TracktionCompressorControl, string>;

export function isTracktionCompressorControl(value: unknown): value is TracktionCompressorControl {
	return typeof value === 'string' && Object.hasOwn(tracktionCompressorCurveTags, value);
}

export function tracktionCompressorControlRange(control: TracktionCompressorControl): readonly [number, number] {
	const [minimum, maximum] = SAVED_COMPRESSOR_EFFECT_DEFINITION.ranges[control];
	return [minimum, maximum];
}

type Settings = Readonly<Record<string, number>>;
type Parameter = Readonly<{
	kind?: string;
	minimum?: number;
	maximum?: number;
	integer?: boolean;
	even?: boolean;
	options?: readonly Readonly<{ value: unknown }>[];
}>;
type AudacityRackType = Exclude<TracktionRackSettingsType, keyof typeof editorRanges>;

export type TracktionRackSettingsCommand = Readonly<{
	kind: 'setRackEffectSettings';
	rackId: string;
	effectType: TracktionRackSettingsType;
	settings: Settings;
}>;

export type TracktionDynamicsAnalysisRequest = Readonly<{ kind: 'readDynamicsAnalysis'; rackId: string }>;

const editorRanges = {
	'noise-gate': { ...NOISE_GATE_EFFECT_DEFINITION.ranges, stereoLink: [0, 1] },
	'auto-tune': { ...AUTO_TUNE_EFFECT_DEFINITION.ranges, key: [0, 11], scale: [0, 2] },
	'multi-tap-delay': { ...STANDARD_DELAY_EFFECT_DEFINITION.ranges, delayType: [0, 2] },
	deesser: DEESSER_EFFECT_DEFINITION.ranges,
	'multiband-compressor': MULTIBAND_COMPRESSOR_EFFECT_DEFINITION.ranges,
	compressor: SAVED_COMPRESSOR_EFFECT_DEFINITION.ranges,
	limiter: SAVED_LIMITER_EFFECT_DEFINITION.ranges,
	reverb: REVERB_EFFECT_DEFINITION.ranges,
	vocoder: { ...STANDARD_MODULATION_EFFECT_DEFINITIONS.vocoder.ranges, outputMode: [0, 1] },
	'hum-removal': HUM_REMOVAL_EFFECT_DEFINITION.ranges,
} as const;
const fixedGeometry: Partial<Record<TracktionRackSettingsType, readonly string[]>> = {
	'noise-gate': ['lookahead'],
	limiter: ['lookahead'],
	reverb: ['decay', 'preDelay'],
	'audacity-auto-duck': ['maximumPause', 'outerFadeDown', 'outerFadeUp', 'innerFadeUp'],
	'audacity-classic-filters': ['family', 'direction', 'order'],
	'audacity-compressor': ['lookaheadMs'],
	'audacity-filter-curve-eq': ['filterLength'],
	'audacity-graphic-eq': ['filterLength'],
	'audacity-limiter': ['lookaheadMs', 'limitTruePeaks'],
	'audacity-phaser': ['stages'],
	'audacity-reverb': ['preDelay'],
	'audacity-distortion': ['mode', 'dcBlock'],
};
const graphicEq = AUDACITY_EFFECT_DEFINITIONS['audacity-graphic-eq'].params;
const graphicEqBandFields = graphicEq.gains.frequencies.map((_: number, index: number) => `band${String(index).padStart(2, '0')}`);
const delayTypes = STANDARD_DELAY_EFFECT_DEFINITION.choices.delayType.options;

export function isTracktionRackSettingsType(type: unknown): type is TracktionRackSettingsType {
	return typeof type === 'string' && Object.hasOwn(tracktionRackPluginTypes, type);
}

export function tracktionRackEffectId(scope: string, target: unknown, effect: string): string {
	const kind = scope === 'group' || scope === 'send' ? 'mixer-node' : scope;
	return tracktionAutomationToken(JSON.stringify([kind, kind === 'master' ? null : String(target), effect]));
}

export function canUpdateTracktionRackSettings(type: TracktionRackSettingsType, previous: Settings, next: Settings, sampleRate?: number): boolean {
	if (type === 'reverb' && (previous.mix === 0 || next.mix === 0)) return false;
	if (type === 'multi-tap-delay') {
		const beforePitch = previous.mix === 0 ? 0 : previous.pitchShift;
		const afterPitch = next.mix === 0 ? 0 : next.pitchShift;
		if (beforePitch !== afterPitch || (beforePitch !== 0 && previous.echoes !== next.echoes)) return false;
		if (sampleRate === undefined) return previous.time === next.time && previous.echoes === next.echoes && previous.delayType === next.delayType;
		return delayMinimumFrames(next, sampleRate) <= delayMinimumFrames(previous, sampleRate);
	}
	if (type === 'audacity-auto-duck' && sampleRate !== undefined) {
		return audacityLiveEffectLatencyFrames(type, sampleRate, previous) === audacityLiveEffectLatencyFrames(type, sampleRate, next);
	}
	if (type === 'audacity-click-removal') {
		const bypassed = (settings: Settings): boolean => settings.threshold === 0 || settings.maximumWidth === 0;
		return bypassed(previous) === bypassed(next);
	}
	if (type === 'audacity-reverb' && sampleRate !== undefined && previous.preDelay !== undefined && next.preDelay !== undefined) {
		return Math.round(previous.preDelay / 1000 * sampleRate) === Math.round(next.preDelay / 1000 * sampleRate);
	}
	return (fixedGeometry[type] ?? []).every(field => previous[field] === next[field]);
}

function delayMinimumFrames(settings: Settings, sampleRate: number): number {
	const params = { ...settings, delayType: delayTypes[settings.delayType ?? 0] };
	return Math.ceil(standardDelayTailSeconds({ ...params, mix: 1, pitchShift: 0 }, sampleRate) * sampleRate)
		+ standardDelayLatencyFrames(params, sampleRate) + 2;
}

function audacityFields(type: AudacityRackType): Readonly<Record<string, Parameter>> {
	return AUDACITY_EFFECT_DEFINITIONS[type].params;
}

function inRange(number: unknown, minimum: number, maximum: number): number is number {
	return typeof number === 'number' && Number.isFinite(number) && number >= minimum && number <= maximum;
}

function isFirLength(value: unknown): value is number {
	return inRange(value, 21, 8191) && Number.isInteger(value) && value % 2 === 1;
}

function readFilterCurveSettings(value: unknown): Settings {
	const name = 'Tracktion Filter Curve EQ settings';
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${name} are required.`);
	const pointCount = readClosedDomainField(value as Readonly<Record<string, unknown>>, 'pointCount', name);
	const fieldCount = Object.keys(value).length;
	if (!inRange(pointCount, 0, (fieldCount - 3) / 2) || !Number.isInteger(pointCount) || pointCount * 2 + 3 !== fieldCount) {
		throw new RangeError('Invalid Tracktion Filter Curve EQ point count.');
	}
	const points = Array.from({ length: pointCount }, (_, index) => [`frequency${index}`, `gain${index}`] as const);
	const settings = readClosedDomainRecord(value, name, ['filterLength', 'linearFrequencyScale', 'pointCount', ...points.flat()]);
	const { filterLength, linearFrequencyScale } = settings;
	if (!isFirLength(filterLength) || (linearFrequencyScale !== 0 && linearFrequencyScale !== 1)) {
		throw new RangeError('Invalid Tracktion Filter Curve EQ geometry.');
	}
	const result: Record<string, number> = { filterLength, linearFrequencyScale, pointCount };
	let previous = -1;
	for (const [frequencyField, gainField] of points) {
		const frequency = settings[frequencyField];
		const gain = settings[gainField];
		if (!inRange(frequency, 0, 24_000) || frequency <= previous || !inRange(gain, -120, 60)) {
			throw new RangeError('Invalid or unordered Tracktion Filter Curve EQ point.');
		}
		result[frequencyField] = frequency;
		result[gainField] = gain;
		previous = frequency;
	}
	return result;
}

export function readTracktionRackSettings(type: TracktionRackSettingsType, value: unknown): Settings {
	if (type === 'audacity-filter-curve-eq') return readFilterCurveSettings(value);
	if (type === 'audacity-graphic-eq') {
		const settings = readClosedDomainRecord(value, 'Tracktion Graphic EQ settings', ['filterLength', 'interpolation', ...graphicEqBandFields]);
		const { filterLength, interpolation } = settings;
		if (!isFirLength(filterLength)
			|| !inRange(interpolation, 0, graphicEq.interpolation.options.length - 1) || !Number.isInteger(interpolation)) {
			throw new RangeError('Invalid Tracktion Graphic EQ geometry.');
		}
		const bands = graphicEqBandFields.map((field: string) => {
			const gain = settings[field];
			if (!inRange(gain, graphicEq.gains.minimum, graphicEq.gains.maximum)) throw new RangeError(`Invalid Tracktion Graphic EQ ${field}.`);
			return [field, gain] as const;
		});
		return { filterLength, interpolation, ...Object.fromEntries(bands) };
	}
	if (type === 'noise-gate' || type === 'auto-tune' || type === 'multi-tap-delay' || type === 'compressor' || type === 'limiter' || type === 'reverb' || type === 'hum-removal'
		|| type === 'vocoder' || isBandDynamicsEffect(type)) {
		const ranges = editorRanges[type];
		const settings = readClosedDomainRecord(value, 'Tracktion rack settings', Object.keys(ranges));
		return Object.fromEntries(Object.entries(ranges).map(([field, [minimum, maximum]]) => {
			const number = settings[field];
			const discrete = field === 'stereoLink' || field === 'harmonics' || field === 'bands' || field === 'outputMode'
				|| field === 'echoes' || field === 'delayType' || field === 'key' || field === 'scale';
			if (!inRange(number, minimum, maximum) || (discrete && !Number.isInteger(number))) {
				throw new RangeError(`Invalid Tracktion rack parameter ${field}.`);
			}
			return [field, number];
		}));
	}
	const fields = audacityFields(type);
	const settings = readClosedDomainRecord(value, 'Tracktion Audacity filter settings', Object.keys(fields));
	return Object.fromEntries(Object.entries(fields).map(([field, descriptor]) => {
		const number = settings[field];
		const { kind, options, minimum = 0, maximum = kind === 'boolean' ? 1 : (options?.length ?? 0) - 1, integer, even } = descriptor;
		const maximumLive = type === 'audacity-auto-duck' && field === 'maximumPause' ? 7 : maximum;
		if (!inRange(number, minimum, maximumLive) || ((integer || options || kind === 'boolean') && !Number.isInteger(number))
			|| (even && number % 2 !== 0)) throw new RangeError(`Invalid Tracktion filter parameter ${field}.`);
		return [field, number];
	}));
}

export function tracktionRackSettings(type: TracktionRackSettingsType, input: Readonly<Record<string, unknown>>): Settings {
	if (type === 'noise-gate') {
		const { stereoLink, ...numeric } = normalizeNoiseGateParams(input);
		return readTracktionRackSettings(type, { ...numeric, stereoLink: stereoLink === 'linked' ? 1 : 0 });
	}
	if (type === 'hum-removal') return readTracktionRackSettings(type, normalizeHumRemovalParams(input));
	if (type === 'auto-tune') {
		const { amount, retune, mix, key, scale } = normalizeAutoTuneParams(input);
		return readTracktionRackSettings(type, { amount, retune, mix, key: AUTO_TUNE_KEYS.indexOf(key),
			scale: AUTO_TUNE_EFFECT_DEFINITION.choices.scale.options.indexOf(scale) });
	}
	if (type === 'multi-tap-delay') {
		const { delayType, ...numeric } = normalizeStandardDelayParams(input);
		return readTracktionRackSettings(type, { ...numeric, delayType: delayTypes.indexOf(String(delayType)) });
	}
	if (type === 'vocoder') {
		const { outputMode, ...numeric } = normalizeStandardModulationParams(type, input);
		return readTracktionRackSettings(type, { ...numeric, outputMode: outputMode === 'both-channels' ? 0 : 1 });
	}
	if (type === 'compressor' || type === 'limiter' || type === 'reverb') {
		const defaults = type === 'reverb' ? REVERB_EFFECT_DEFINITION.defaults
			: type === 'compressor' ? SAVED_COMPRESSOR_EFFECT_DEFINITION.defaults : SAVED_LIMITER_EFFECT_DEFINITION.defaults;
		return readTracktionRackSettings(type, Object.fromEntries(Object.entries(defaults).map(([field, fallback]) =>
			[field, input[field] === undefined ? fallback : input[field]])));
	}
	if (isBandDynamicsEffect(type)) return normalizeBandDynamicsParams(type, input);
	const settings = normalizeAudacityEffectParams(type, input) as Readonly<Record<string, unknown>>;
	if (type === 'audacity-filter-curve-eq') {
		const points = settings.points as readonly Readonly<{ frequency: number; gain: number }>[];
		const fields: Record<string, unknown> = { filterLength: settings.filterLength,
			linearFrequencyScale: Number(settings.linearFrequencyScale), pointCount: points.length };
		for (const [index, { frequency, gain }] of points.entries()) {
			fields[`frequency${index}`] = frequency;
			fields[`gain${index}`] = gain;
		}
		return readTracktionRackSettings(type, fields);
	}
	if (type === 'audacity-graphic-eq') {
		const { filterLength, interpolation, gains } = settings;
		if (!Array.isArray(gains)) throw new TypeError('Graphic EQ requires a band gain array.');
		return readTracktionRackSettings(type, {
			filterLength, interpolation: graphicEq.interpolation.options.findIndex((option: Readonly<{ value: unknown }>) => option.value === interpolation),
			...Object.fromEntries(graphicEqBandFields.map((field: string, index: number) => [field, gains[index]])),
		});
	}
	const fields = audacityFields(type);
	return readTracktionRackSettings(type, Object.fromEntries(Object.entries(settings).map(([field, value]) =>
		[field, fields[field]?.options?.findIndex(option => option.value === value) ?? (typeof value === 'boolean' ? Number(value) : value)])));
}

export function validateTracktionRackSettingsRequest(request: Readonly<Record<string, unknown>>): void {
	validateTracktionRackId(request.rackId);
	if (!isTracktionRackSettingsType(request.effectType)) {
		throw new TypeError('Invalid Tracktion rack effect settings handle.');
	}
	readTracktionRackSettings(request.effectType, request.settings);
}

export function validateTracktionRackId(rackId: unknown): void {
	if (typeof rackId !== 'string' || !/^[a-f0-9]{64}$/u.test(rackId)) throw new TypeError('Invalid Tracktion rack ID.');
}

export function isTracktionDynamicsAnalysisType(type: unknown): type is 'multiband-compressor' | 'audacity-compressor' | 'audacity-limiter' {
	return type === 'multiband-compressor' || type === 'audacity-compressor' || type === 'audacity-limiter';
}

export function readTracktionDynamicsAnalysis(value: unknown): DynamicsAnalysisWindow | null {
	if (value === null) return null;
	const { sequence, effectType, frames, seconds, inputPeak, outputPeak, reductionDb } = readClosedDomainRecord(
		value, 'Tracktion rack activity', ['sequence', 'effectType', 'frames', 'seconds', 'inputPeak', 'outputPeak', 'reductionDb']);
	if (!isTracktionDynamicsAnalysisType(effectType)
		|| !inRange(sequence, 1, Number.MAX_SAFE_INTEGER) || !Number.isSafeInteger(sequence)
		|| !inRange(frames, 1, Number.MAX_SAFE_INTEGER) || !Number.isSafeInteger(frames)
		|| typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0
		|| !inRange(inputPeak, 0, Number.MAX_VALUE) || !inRange(outputPeak, 0, Number.MAX_VALUE)
		|| !inRange(reductionDb, -Number.MAX_VALUE, 0)) throw new RangeError('Invalid Tracktion rack activity.');
	return { sequence, effectType, frames, seconds, inputPeak, outputPeak, reductionDb };
}
