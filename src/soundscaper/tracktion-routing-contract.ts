/* SPDX-License-Identifier: AGPL-3.0-only */

import { readClosedDomainRecord } from '../common/foundation/closed-domain-value.ts';

export type TracktionRoutingTrackId = `${bigint}`;
export type TracktionTrackOutput = 'main' | 'none' | TracktionRoutingTrackId;

export interface TracktionTrackMix {
	readonly gainDb: number;
	readonly pan: number;
	readonly muted: boolean;
	readonly solo: boolean;
}

export interface TracktionCompressor {
	readonly detectorTrackId: TracktionRoutingTrackId | null;
	readonly thresholdDb: number;
	readonly slope: number;
	readonly attackMs: number;
	readonly releaseMs: number;
	readonly enabled: boolean;
}

export interface TracktionTrackRouting {
	readonly mix: TracktionTrackMix;
	readonly output: TracktionTrackOutput | 'device' | 'submix';
	readonly compressor: TracktionCompressor | null;
	readonly compressorEditable: boolean;
}

export type TracktionMixerEdit = (Readonly<{ kind: 'setTrackMix' }> & TracktionTrackMix)
	| Readonly<{ kind: 'setTrackOutput'; output: TracktionTrackOutput }>
	| Readonly<{ kind: 'setTrackCompressor'; compressor: TracktionCompressor | null }>;

export type TracktionRoutingCommand = Readonly<{ revision: number; trackId: string }> & (
	| Readonly<{ kind: 'trackRouting' }>
	| Readonly<{ kind: 'setTrackOutput'; output: TracktionTrackOutput }>
	| Readonly<{ kind: 'setTrackCompressor'; compressor: TracktionCompressor | null }>
);

export function readTracktionTrackOutput(value: unknown): TracktionTrackOutput {
	if (value === 'main' || value === 'none') return value;
	return readTracktionRoutingTrackId(value);
}

export function readTracktionRoutingTrackId(value: unknown): TracktionRoutingTrackId {
	if (typeof value !== 'string' || !/^[1-9][0-9]{0,19}$/u.test(value) || BigInt(value) > 18_446_744_073_709_551_615n) {
		throw new TypeError('Invalid Tracktion routing track ID.');
	}
	return value as TracktionRoutingTrackId;
}

export function readTracktionCompressor(value: unknown): TracktionCompressor | null {
	if (value === null) return null;
	const { detectorTrackId, thresholdDb, slope, attackMs, releaseMs, enabled } = readClosedDomainRecord(value, 'Tracktion compressor',
		['detectorTrackId', 'thresholdDb', 'slope', 'attackMs', 'releaseMs', 'enabled']);
	if (typeof enabled !== 'boolean') throw new TypeError('Invalid Tracktion compressor enabled flag.');
	return Object.freeze({
		detectorTrackId: detectorTrackId === null ? null : readTracktionRoutingTrackId(detectorTrackId),
		thresholdDb: readSetting(thresholdDb, -40, 0), slope: readSetting(slope, 0, 0.95),
		attackMs: readSetting(attackMs, 0.3, 200), releaseMs: readSetting(releaseMs, 10, 300), enabled,
	});
}

export function readTracktionRouting(value: unknown): TracktionTrackRouting {
	const { mix, output, compressor, compressorEditable } = readClosedDomainRecord(value, 'Tracktion track routing',
		['mix', 'output', 'compressor', 'compressorEditable']);
	if (typeof compressorEditable !== 'boolean' || (!compressorEditable && compressor !== null)) {
		throw new TypeError('Invalid Tracktion compressor editability.');
	}
	return Object.freeze({ mix: readTracktionTrackMix(mix),
		output: output === 'device' || output === 'submix' ? output : readTracktionTrackOutput(output),
		compressor: readTracktionCompressor(compressor), compressorEditable });
}

export function readTracktionTrackMix(value: unknown): TracktionTrackMix {
	const { gainDb, pan, muted, solo } = readClosedDomainRecord(value, 'Tracktion mixer state', ['gainDb', 'pan', 'muted', 'solo']);
	if (typeof gainDb !== 'number' || !Number.isFinite(gainDb) || gainDb < -100 || gainDb > 6
		|| typeof pan !== 'number' || !Number.isFinite(pan) || pan < -1 || pan > 1
		|| typeof muted !== 'boolean' || typeof solo !== 'boolean') throw new TypeError('Invalid Tracktion mixer state.');
	return Object.freeze({ gainDb, pan, muted, solo });
}

function readSetting(value: unknown, low: number, high: number): number {
	if (typeof value !== 'number' || !Number.isFinite(value) || value < low || value > high) {
		throw new RangeError('The Tracktion compressor value is out of range.');
	}
	return value;
}
