/* SPDX-License-Identifier: AGPL-3.0-only */

import { AUDIO_EDITOR_COORDINATE_MAXIMUM_DENOMINATOR, AUDIO_EDITOR_FOUNDATION_MAXIMUM_EVENTS } from '../common/editor/project-foundation-validation.ts';
import { compareRationals, normalizeRational, type Rational } from '../common/editor/timeline-time.ts';
import { validateSoundscaperProject, type SoundscaperProject } from './editor-project-validation.ts';

type DataRecord = Record<string, unknown>;
type TimingMapRepair = Readonly<{
	withHeldEvents: DataRecord; retained: DataRecord; omitted: readonly number[]; normalized?: readonly number[];
	omittedNumerators?: ReadonlySet<number>; orderRepairReason?: string;
}>;

/** Use stable IDs as missing display names while retaining the complete saved sequence authority. */
export function repairSoundscaperRecoverySequenceNames(saved: DataRecord, available: ReadonlySet<string>):
	Readonly<{ project: SoundscaperProject; slots: readonly number[] }> | null {
	if (!Array.isArray(saved.sequences)) return null;
	const sequences: readonly unknown[] = saved.sequences;
	let repaired: unknown[] | undefined;
	const slots: number[] = [];
	for (const [index, value] of sequences.entries()) {
		const sequence = record(value);
		if (typeof sequence?.id !== 'string' || Object.hasOwn(sequence, 'name')) continue;
		(repaired ??= sequences.slice())[index] = { ...sequence, name: sequence.id };
		slots.push(index);
	}
	if (!repaired) return null;
	const project = { ...saved, sequences: repaired };
	try {
		return validateSoundscaperProject(project) && project.sources.every(({ id }) => available.has(id)) ? { project, slots } : null;
	} catch { return null; }
}

export function repairTempoEvents(value: unknown): TimingMapRepair | null {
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
	// An omitted rate depends on its preceding event. Exact rates can also be reordered.
	const reordered = omitted.length === 0 ? repairTempoEventOrder(map, checked) : null;
	if (reordered) return { ...reordered, normalized };
	if (omitted.length || normalized.length) {
		return { withHeldEvents: { ...map, events: checked }, retained: { ...map, events: retained }, omitted, normalized };
	}
	return null;
}

/** Use the saved clock authority with an intact origin. The complete map must still pass admission. */
function repairTempoEventOrder(map: DataRecord, events: readonly DataRecord[]): TimingMapRepair | null {
	if (events.length < 3) return null;
	if (map.mode === 'sampleLocked') {
		const timed: { event: DataRecord; sample: number }[] = [];
		for (const [index, event] of events.entries()) {
			const sample = event.samplePosition;
			if (typeof sample !== 'number' || !Number.isSafeInteger(sample) || (index === 0 ? sample !== 0 : sample <= 0)) return null;
			timed.push({ event, sample });
		}
		timed.sort((left, right) => left.sample - right.sample);
		return orderedTempoMap(map, events, timed.map(({ event }) => event), 'sample');
	}
	const timed: { event: DataRecord; beat: Rational }[] = [];
	try {
		for (const [index, event] of events.entries()) {
			const position = record(event.beat);
			if (typeof position?.num !== 'number' || typeof position.den !== 'number') return null;
			const beat = normalizeRational({ num: position.num, den: position.den }, {
				maximumDenominator: AUDIO_EDITOR_COORDINATE_MAXIMUM_DENOMINATOR,
			});
			if (beat.num !== position.num || beat.den !== position.den || (index === 0 ? beat.num !== 0 : beat.num <= 0)) return null;
			timed.push({ event, beat });
		}
	} catch { return null; }
	timed.sort((left, right) => compareRationals(left.beat, right.beat));
	return orderedTempoMap(map, events, timed.map(({ event }) => event), 'beat');
}

function orderedTempoMap(map: DataRecord, events: readonly DataRecord[], ordered: readonly DataRecord[], clock: 'beat' | 'sample'): TimingMapRepair | null {
	if (ordered.every((event, index) => event === events[index])) return null;
	const repaired = { ...map, events: ordered };
	return { withHeldEvents: repaired, retained: repaired, omitted: [],
		orderRepairReason: `Restored the original order of tempo events from their saved ${clock} positions.` };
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

/** Use intact bar positions or preserve a prefix when the damaged meters are all at the end. */
export function repairSignatureEvents(value: unknown): TimingMapRepair | null {
	const map = record(value);
	if (!Array.isArray(map?.events) || map.events.length > AUDIO_EDITOR_FOUNDATION_MAXIMUM_EVENTS) return null;
	const events: readonly unknown[] = map.events;
	const checked: DataRecord[] = [];
	const omitted: number[] = [];
	const omittedNumerators = new Set<number>();
	let preceding: Readonly<{ numerator: number; denominator: number }> | null = null;
	for (const [slot, value] of events.entries()) {
		const event = record(value);
		if (!event) return null;
		const { numerator, denominator } = event;
		const validNumerator = typeof numerator === 'number' && Number.isSafeInteger(numerator) && numerator >= 1 && numerator <= 1_000;
		const validDenominator = validSignatureDenominator(denominator);
		if (validNumerator && validDenominator) {
			if (omitted.length) return null;
			preceding = { numerator, denominator };
			checked.push(event);
			continue;
		}
		if (!preceding || (!validNumerator && !validDenominator)) return null;
		const field = validDenominator ? 'numerator' : 'denominator';
		checked.push({ ...event, [field]: preceding[field] });
		if (field === 'numerator') omittedNumerators.add(slot);
		omitted.push(slot);
	}
	if (omitted.length) return {
		withHeldEvents: { ...map, events: checked }, retained: { ...map, events: events.slice(0, omitted[0]) }, omitted, omittedNumerators,
	};
	if (checked.length < 3 || checked[0]?.bar !== 0
		|| checked.some(({ bar }) => typeof bar !== 'number' || !Number.isSafeInteger(bar) || bar < 0)) return null;
	const ordered = [...checked].sort((left, right) => Number(left.bar) - Number(right.bar));
	if (ordered.every((event, index) => event === checked[index])) return null;
	const repaired = { ...map, events: ordered };
	return { withHeldEvents: repaired, retained: repaired, omitted,
		orderRepairReason: 'Restored the original order of time signatures from their saved bar positions.' };
}

function validSignatureDenominator(value: unknown): value is number {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return false;
	const denominator = BigInt(value);
	return (denominator & (denominator - 1n)) === 0n;
}

function record(value: unknown): DataRecord | null {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as DataRecord : null;
}
