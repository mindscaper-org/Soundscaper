/* SPDX-License-Identifier: AGPL-3.0-only */

import { createIndexedTempoClock } from '../common/editor/indexed-tempo-projector.ts';
import type { SignatureMap } from '../common/editor/musical-grid.ts';
import { addRationals, compareRationals, multiplyDivideRationals, subtractRationals, type HoldTempoMap, type Rational } from '../common/editor/timeline-time.ts';
import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';
import { element } from './tracktion-legacy-edit-xml.ts';

// Tracktion stores denominator pulses as beats. Soundscaper stores quarter
// notes and anchors each signature change to a bar.
export function buildLegacyTracktionTempo(tempo: HoldTempoMap, signatures: SignatureMap, sampleRate: number) {
	let startBeat = 0;
	let quarterBeat: Rational = { num: 0, den: 1 };
	const meters = signatures.events.map(({ bar, numerator, denominator }, index) => {
		const previous = signatures.events[index - 1];
		if (previous) {
			const pulses = (bar - previous.bar) * previous.numerator;
			startBeat += pulses;
			if (startBeat > 0x7fffffff) throw unsupported();
			quarterBeat = addRationals(quarterBeat, multiplyDivideRationals(pulses, 4, previous.denominator));
		}
		if (denominator > 0x7fffffff) throw unsupported();
		return { startBeat, quarterBeat, startQuarter: quarterBeat.num / quarterBeat.den, numerator, denominator };
	});

	let meterIndex = 0;
	let previousPosition = -1;
	const tempos = tempo.events.map(({ beat, bpm }) => {
		while (meterIndex + 1 < meters.length && compareRationals(beat, meters[meterIndex + 1]!.quarterBeat) >= 0) ++meterIndex;
		const meter = meters[meterIndex]!;
		const offset = multiplyDivideRationals(subtractRationals(beat, meter.quarterBeat), meter.denominator, 4);
		const position = meter.startBeat + offset.num / offset.den;
		if (position <= previousPosition || position > 0x7fffffff) throw unsupported();
		previousPosition = position;
		return element('TEMPO', { startBeat: position, bpm: bpm.num / bpm.den, curve: 1 });
	});
	const timeSignatures = meters.map(({ startBeat, numerator, denominator }) => element('TIMESIG', { startBeat, numerator, denominator }));
	let clock: ReturnType<typeof createIndexedTempoClock> | undefined;
	const { bpm } = tempo.events[0]!;
	const quarterNotesPerSecond = bpm.num / (60 * bpm.den);
	return {
		xml: element('TEMPOSEQUENCE', {}, [...tempos, ...timeSignatures].join('\n')),
		beatAtTime(seconds: number): number {
			const quarter = seconds < 0 ? seconds * quarterNotesPerSecond
				: (clock ??= createIndexedTempoClock(tempo, sampleRate)).beatAtTime(seconds);
			let first = 1;
			let last = meters.length;
			while (first < last) {
				const middle = (first + last) >>> 1;
				if (meters[middle]!.startQuarter <= quarter) first = middle + 1;
				else last = middle;
			}
			const meter = meters[first - 1]!;
			return meter.startBeat + (quarter - meter.startQuarter) * meter.denominator / 4;
		},
	};
}

function unsupported(): UnsupportedTracktionProjection {
	return new UnsupportedTracktionProjection('This tempo or time signature map exceeds Tracktion’s beat range.');
}
