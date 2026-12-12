/* SPDX-License-Identifier: AGPL-3.0-only */

import { AUDIO_EDITOR_FOUNDATION_MAXIMUM_EVENTS } from '../common/editor/project-foundation-validation.ts';
import { compareRationals, normalizeRational, type Rational } from '../common/editor/timeline-time.ts';

type DataRecord = Record<string, unknown>;
type TimingMapRepair = Readonly<{
	withHeldEvents: DataRecord; retained: DataRecord; omitted: readonly number[]; normalized?: readonly number[];
}>;

export function repairTempoEventRates(value: unknown): TimingMapRepair | null {
	const map = record(value);
	if (map?.mode !== 'musical' && map?.mode !== 'sampleLocked') return null;
	if (!Array.isArray(map.events) || map.events.length > AUDIO_EDITOR_FOUNDATION_MAXIMUM_EVENTS) return null;
	const events: readonly unknown[] = map.events;
	const checked: DataRecord[] = [];
	const retained: DataRecord[] = [];
	const omitted: number[] = [];
	const normalized: number[] = [];
	let precedingRate: Rational | null = null;
	for (const [slot, value] of events.entries()) {
		const event = record(value);
		if (!event) return null;
		const bpm = record(event.bpm);
		const rate = recoveryTempoRate(bpm);
		if (rate) {
			let repaired = event;
			if (bpm?.num !== rate.num || bpm?.den !== rate.den) {
				repaired = { ...event, bpm: rate };
				normalized.push(slot);
			}
			precedingRate = rate;
			checked.push(repaired);
			retained.push(repaired);
			continue;
		}
		if (!precedingRate || map.mode === 'sampleLocked') return null;
		checked.push({ ...event, bpm: precedingRate });
		omitted.push(slot);
	}
	return omitted.length || normalized.length
		? { withHeldEvents: { ...map, events: checked }, retained: { ...map, events: retained }, omitted, normalized } : null;
}

function recoveryTempoRate(bpm: DataRecord | null): Rational | null {
	if (typeof bpm?.num !== 'number' || typeof bpm.den !== 'number' || bpm.num <= 0 || bpm.den <= 0) return null;
	try {
		const rate = normalizeRational({ num: bpm.num, den: bpm.den });
		if (compareRationals(rate, 1_000) > 0) return null;
		if (rate.num === bpm.num && rate.den === bpm.den) return rate;
		return Object.keys(bpm).length === 2 ? rate : null;
	} catch { return null; }
}

/** Preserve the valid prefix only when no later authored meter depends on a damaged one. */
export function repairTrailingSignatureDenominators(value: unknown): TimingMapRepair | null {
	const map = record(value);
	if (!Array.isArray(map?.events) || map.events.length > AUDIO_EDITOR_FOUNDATION_MAXIMUM_EVENTS) return null;
	const events: readonly unknown[] = map.events;
	const checked: DataRecord[] = [];
	const omitted: number[] = [];
	let precedingDenominator: number | null = null;
	for (const [slot, value] of events.entries()) {
		const event = record(value);
		if (!event) return null;
		const denominator = event.denominator;
		if (validSignatureDenominator(denominator)) {
			if (omitted.length) return null;
			precedingDenominator = denominator;
			checked.push(event);
			continue;
		}
		if (precedingDenominator === null) return null;
		checked.push({ ...event, denominator: precedingDenominator });
		omitted.push(slot);
	}
	return omitted.length ? {
		withHeldEvents: { ...map, events: checked }, retained: { ...map, events: events.slice(0, omitted[0]) }, omitted,
	} : null;
}

function validSignatureDenominator(value: unknown): value is number {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return false;
	const denominator = BigInt(value);
	return (denominator & (denominator - 1n)) === 0n;
}

function record(value: unknown): DataRecord | null {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as DataRecord : null;
}
