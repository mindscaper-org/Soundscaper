/* SPDX-License-Identifier: AGPL-3.0-only */

import { isAudioEditorProjectSampleRate } from '../common/editor/project-sample-rate.ts';
import { readClosedDomainRecord } from '../common/foundation/closed-domain-value.ts';

export type TracktionOscillator = 'sine' | 'square' | 'sawtooth' | 'triangle';

export interface TracktionMidiAudition {
	readonly waveform: TracktionOscillator;
	readonly sampleRate: number;
	readonly pitch: number;
	readonly bend: number;
	readonly left: number;
	readonly right: number;
}

export type TracktionMidiAuditionCommand = TracktionMidiAudition & Readonly<{ kind: 'renderMidiAudition'; asset: string }>;

export const tracktionMidiAuditionChannel = 'soundscaper-tracktion:midi-audition';
export const tracktionMidiAuditionDuration = .35;

export function isTracktionOscillator(value: unknown): value is TracktionOscillator {
	return value === 'sine' || value === 'square' || value === 'sawtooth' || value === 'triangle';
}

export function readTracktionMidiAudition(value: unknown): TracktionMidiAudition {
	const { waveform, sampleRate, pitch, bend, left, right } = readClosedDomainRecord(value, 'Tracktion piano audition',
		['waveform', 'sampleRate', 'pitch', 'bend', 'left', 'right']);
	if (!isTracktionOscillator(waveform) || !isAudioEditorProjectSampleRate(sampleRate)
		|| !inRange(pitch, 0, 127) || !Number.isInteger(pitch) || !inRange(bend, -129, 129)
		|| !inRange(left, 0, 1) || !inRange(right, 0, 1)) throw new TypeError('The Tracktion piano audition is invalid.');
	return { waveform, sampleRate, pitch, bend, left, right };
}

function inRange(value: unknown, low: number, high: number): value is number {
	return typeof value === 'number' && value >= low && value <= high;
}
