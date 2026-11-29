/* SPDX-License-Identifier: AGPL-3.0-only */

import { compileMidiExpression, midiExpressionStateIndex, midiNoteSoundEnd, type MidiExpressionTimeline } from '../common/editor/engine/midi-expression.ts';
import { createMidiMonoVoiceIndex } from '../common/editor/engine/midi-mono-voices.ts';
import type { MidiFileEvent } from '../common/editor/midi-file-types.ts';
import type { MidiClipData, MidiNote } from '../common/editor/midi-model.ts';
import { isMidiPitchWheel } from './tracktion-legacy-midi-pitch.ts';

type FrameRange = { readonly start: number; readonly end: number };
type Voice = { readonly index: number; readonly note: MidiNote; readonly startFrame: number; readonly soundEnd: number };
type PlayableNote = FrameRange & { readonly note: MidiNote; readonly stopWithoutTail?: boolean };

function controllerNumber(event: MidiFileEvent): number | undefined {
	return (event.status & 0xf0) === 0xb0 ? event.data[0] : undefined;
}

export function isMidiKeyRelease(event: MidiFileEvent): boolean {
	const controller = controllerNumber(event);
	return controller !== undefined && controller >= 123 && controller <= 127;
}

export function isMidiPedal(event: MidiFileEvent): boolean {
	const controller = controllerNumber(event);
	return controller === 64 || controller === 66;
}

export function isMidiAllSoundOff(event: MidiFileEvent): boolean {
	return controllerNumber(event) === 120;
}

export function legacyMidiNeedsClipSynth(score: MidiClipData): boolean {
	return score.interchange?.events.some(event => isMidiAllSoundOff(event) || isMidiPitchWheel(event)
		|| controllerNumber(event) === 126) ?? false;
}

/** Project sounding keys onto ordinary Tracktion notes on the source clock. */
export function compileLegacyMidiNotes(score: MidiClipData, sourceEnd: number) {
	const events = score.interchange?.events.filter(event => isMidiKeyRelease(event) || isMidiPedal(event)
		|| isMidiAllSoundOff(event) || controllerNumber(event) === 121) ?? [];
	const expression = events.length ? compileMidiExpression(events) : undefined;
	return function* (channel: number, notes: readonly MidiNote[]): Generator<PlayableNote> {
		const timeline = expression?.[channel];
		if (timeline?.states.some(state => state.mono && state.frame < sourceEnd)) {
			const voices = notes.map((note, index): Voice => ({ index, note, startFrame: note.startFrame,
				soundEnd: soundingEnd(note, timeline, sourceEnd) })).filter(voice => voice.soundEnd > voice.startFrame);
			yield* projectMonoVoices(voices, timeline, sourceEnd);
		} else {
			for (const note of notes) {
				const start = note.startFrame;
				const end = soundingEnd(note, timeline, sourceEnd);
				if (end > start) yield { note, start, end };
			}
		}
	};
}

function soundingEnd(note: MidiNote, timeline: MidiExpressionTimeline | undefined, sourceEnd: number): number {
	if (timeline) return Math.min(sourceEnd, midiNoteSoundEnd(note, timeline));
	if (note.onsetStop?.kind === 'all-sound-off') return note.startFrame;
	if (note.onsetStop?.kind === 'all-notes-off') return Math.min(sourceEnd, note.onsetStop.soundEndFrame ?? sourceEnd);
	return note.startFrame + note.durationFrames;
}

function* projectMonoVoices(voices: readonly Voice[], timeline: MidiExpressionTimeline, sourceEnd: number): Generator<PlayableNote> {
	const index = createMidiMonoVoiceIndex(voices.map(voice => ({ ...voice, timeline })));
	const poly: FrameRange[] = [];
	const mono = new Map<number, FrameRange[]>();
	for (const window of modeWindows(timeline, sourceEnd)) {
		if (!window.mono) { poly.push(window); continue; }
		// Visit each winner change once, even when many older keys remain held.
		for (let start = window.start; start < window.end;) {
			const winner = index.winner(timeline, start);
			const end = Math.min(winner.end, window.end);
			if (winner.index >= 0) {
				const ranges = mono.get(winner.index);
				if (ranges) ranges.push({ start, end }); else mono.set(winner.index, [{ start, end }]);
			}
			start = end;
		}
	}
	const monoAt = (frame: number) => timeline.states[midiExpressionStateIndex(timeline.states, frame)]!.mono;
	for (const voice of voices) {
		const ranges = mono.get(voice.index) ?? [];
		for (let i = firstRangeEndingAfter(poly, voice.startFrame); i < poly.length; ++i) {
			const window = poly[i]!;
			if (window.start >= voice.soundEnd) break;
			ranges.push({ start: Math.max(window.start, voice.startFrame), end: Math.min(window.end, voice.soundEnd) });
		}
		ranges.sort((a, b) => a.start - b.start);
		for (let i = 0; i < ranges.length;) {
			const { start } = ranges[i]!;
			let { end } = ranges[i++]!;
			while (ranges[i]?.start === end) end = ranges[i++]!.end;
			yield { note: voice.note, start, end, stopWithoutTail: end < voice.soundEnd || monoAt(end - 1) || monoAt(end) };
		}
	}
}

function* modeWindows(timeline: MidiExpressionTimeline, sourceEnd: number) {
	let start = 0, mono = false;
	const { states } = timeline;
	for (let i = 0; i < states.length; ++i) {
		const state = states[i]!;
		if (state.frame >= sourceEnd) break;
		// Multiple messages on a sample leave one mode for the following range.
		if (states[i + 1]?.frame === state.frame || state.mono === mono) continue;
		if (state.frame > start) yield { start, end: state.frame, mono };
		start = state.frame;
		mono = state.mono;
	}
	if (sourceEnd > start) yield { start, end: sourceEnd, mono };
}

function firstRangeEndingAfter(ranges: readonly FrameRange[], frame: number): number {
	let low = 0, high = ranges.length;
	while (low < high) {
		const middle = (low + high) >>> 1;
		if (ranges[middle]!.end <= frame) low = middle + 1; else high = middle;
	}
	return low;
}
