/* SPDX-License-Identifier: AGPL-3.0-only */

import { compileMidiExpression, midiNoteSoundEnd } from '../common/editor/engine/midi-expression.ts';
import type { MidiFileEvent } from '../common/editor/midi-file-types.ts';
import type { MidiClipData, MidiNote } from '../common/editor/midi-model.ts';

function controllerNumber(event: MidiFileEvent): number | undefined {
	return (event.status & 0xf0) === 0xb0 ? event.data[0] : undefined;
}

export function isMidiKeyRelease(event: MidiFileEvent): boolean {
	const controller = controllerNumber(event);
	return controller !== undefined && controller >= 123 && controller <= 125;
}

export function isMidiPedal(event: MidiFileEvent): boolean {
	const controller = controllerNumber(event);
	return controller === 64 || controller === 66;
}

export function isMidiAllSoundOff(event: MidiFileEvent): boolean {
	return controllerNumber(event) === 120;
}

export function legacyMidiNeedsClipSynth(score: MidiClipData): boolean {
	return score.interchange?.events.some(isMidiAllSoundOff) ?? false;
}

/** Resolve sounding lifetimes on the source clock so a cold seek can find a held voice. */
export function legacyMidiNoteEnds(score: MidiClipData, sourceEnd: number): (note: MidiNote) => number {
	const events = score.interchange?.events.filter(event => isMidiKeyRelease(event) || isMidiPedal(event)
		|| isMidiAllSoundOff(event) || controllerNumber(event) === 121) ?? [];
	const expression = events.length ? compileMidiExpression(events) : undefined;
	return note => {
		const timeline = expression?.[note.channel];
		if (timeline) return Math.min(sourceEnd, midiNoteSoundEnd(note, timeline));
		if (note.onsetStop?.kind === 'all-sound-off') return note.startFrame;
		if (note.onsetStop?.kind === 'all-notes-off') return Math.min(sourceEnd, note.onsetStop.soundEndFrame ?? sourceEnd);
		return note.startFrame + note.durationFrames;
	};
}
