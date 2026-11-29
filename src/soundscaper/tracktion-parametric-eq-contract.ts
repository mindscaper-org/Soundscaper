/* SPDX-License-Identifier: AGPL-3.0-only */

import { PARAMETRIC_EQ_BAND_TYPES, PARAMETRIC_EQ_MAXIMUM_BANDS, PARAMETRIC_EQ_SLOPES } from '../common/editor/first-party-effects/parametric-eq/definition.js';
import { packParametricEqParams } from '../common/editor/parametric-eq/parameters.js';
import { readClosedDomainRecord } from '../common/foundation/closed-domain-value.ts';
import { tracktionAutomationToken } from './tracktion-automation-contract.ts';

export interface TracktionEqBand {
	readonly slot: string;
	readonly shape: number;
	readonly slope: number;
	readonly frequency: number;
	readonly gain: number;
	readonly q: number;
	readonly active: boolean;
}

export interface TracktionEqSettings {
	readonly outputGain: number;
	readonly bands: readonly TracktionEqBand[];
}

type EqPacket = Readonly<{ outputGainDb: number; bands: readonly Readonly<{
	id: string; type: string; enabled: boolean; frequencyHz: number; gainDb: number; q: number; slopeDbPerOctave: number;
}>[] }>;

export function tracktionParametricEqSettings(values: Readonly<Record<string, unknown>>, effectId: string): TracktionEqSettings {
	const packet = packParametricEqParams(values, effectId) as EqPacket;
	return { outputGain: packet.outputGainDb, bands: packet.bands.map(band => ({
		slot: band.id, shape: PARAMETRIC_EQ_BAND_TYPES.indexOf(band.type), slope: band.slopeDbPerOctave,
		frequency: band.frequencyHz, gain: band.gainDb, q: band.q, active: band.enabled,
	})) };
}

export type TracktionEqControl = Readonly<{ eqId: string }> & (
	| Readonly<{ kind: 'setParametricEq'; settings: TracktionEqSettings; immediate: boolean }>
	| Readonly<{ kind: 'auditionParametricEqBand'; bandId: string | null }>
);

export type TracktionEqSpectrumRequest = Readonly<{ kind: 'readParametricEqSpectrum'; eqId: string }>;
export interface TracktionEqSpectrum {
	readonly sampleRate: number;
	readonly bins: string;
}

export const TRACKTION_EQ_SPECTRUM_SIZE = 4096;
const encodedBinLength = Math.ceil(TRACKTION_EQ_SPECTRUM_SIZE * Float32Array.BYTES_PER_ELEMENT / 3) * 4;
const bandFields = ['slot', 'shape', 'slope', 'frequency', 'gain', 'q', 'active'] as const;
const inRange = (value: unknown, minimum: number, maximum: number): value is number =>
	typeof value === 'number' && value >= minimum && value <= maximum;
const slotId = (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= 160 && !value.includes('\0');

export function tracktionParametricEqId(scope: string, target: unknown, effect: string): string {
	const kind = scope === 'group' || scope === 'send' ? 'mixer-node' : scope;
	return tracktionAutomationToken(JSON.stringify([kind, kind === 'master' ? null : String(target), effect]));
}

export function validateTracktionEqRequest(request: Readonly<Record<string, unknown>>): void {
	if (typeof request.eqId !== 'string' || !/^[a-f0-9]{64}$/u.test(request.eqId)) throw new TypeError('Invalid Tracktion EQ handle.');
	if (request.kind === 'auditionParametricEqBand' && request.bandId !== null && !slotId(request.bandId)) {
		throw new TypeError('Invalid Tracktion EQ audition band.');
	}
	if (request.kind !== 'setParametricEq') return;
	const settings = readClosedDomainRecord(request.settings, 'Tracktion EQ settings', ['outputGain', 'bands']);
	if (typeof request.immediate !== 'boolean' || !inRange(settings.outputGain, -24, 24)
		|| !Array.isArray(settings.bands) || settings.bands.length > PARAMETRIC_EQ_MAXIMUM_BANDS) {
		throw new TypeError('Invalid Tracktion EQ settings.');
	}
	const ids = new Set<unknown>();
	for (const value of settings.bands) {
		const band = readClosedDomainRecord(value, 'Tracktion EQ band', bandFields);
		if (!slotId(band.slot) || ids.has(band.slot) || typeof band.active !== 'boolean'
			|| !inRange(band.shape, 0, PARAMETRIC_EQ_BAND_TYPES.length - 1) || !Number.isInteger(band.shape)
			|| typeof band.slope !== 'number' || !PARAMETRIC_EQ_SLOPES.includes(band.slope)
			|| !inRange(band.frequency, 10, 24_000) || !inRange(band.gain, -24, 24) || !inRange(band.q, .1, 30)) {
			throw new TypeError('Invalid Tracktion EQ band.');
		}
		ids.add(band.slot);
	}
}

export function readTracktionEqSpectrum(value: unknown): TracktionEqSpectrum | null {
	if (value === null) return null;
	const { sampleRate, bins } = readClosedDomainRecord(value, 'Tracktion EQ spectrum', ['sampleRate', 'bins']);
	if (!inRange(sampleRate, 8_000, 768_000) || !Number.isInteger(sampleRate) || typeof bins !== 'string'
		|| bins.length !== encodedBinLength || !/^[a-zA-Z0-9+/]+={0,2}$/u.test(bins)) {
		throw new TypeError('Invalid Tracktion EQ spectrum.');
	}
	return { sampleRate, bins };
}
