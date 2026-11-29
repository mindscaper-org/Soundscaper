/* SPDX-License-Identifier: AGPL-3.0-only */

import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';

import type { ClipCrossfadeRanges } from '../common/editor/audio-clip-overlap.ts';
import { MIDI_COMPACT_SCORE_KEY } from '../common/editor/midi-compact-score.ts';
import type { MidiFileEvent } from '../common/editor/midi-file-types.ts';
import { MIDI_EXTENSION_KEY, readMidiTrack, type MidiClipData, type MidiNote } from '../common/editor/midi-model.ts';
import type { AudioClipLeaf, AudioSourceLeaf, AudioTrackLeaf } from '../common/editor/project-media-types.ts';
import { resolveRuntimeClipProjection } from '../common/editor/runtime-clip-projection.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { colour, element, maximumTracktionEditBytes } from './tracktion-legacy-edit-xml.ts';
import type { legacyTracktionClipRack } from './tracktion-legacy-effects.ts';
import { legacyTracktionClipEnvelope, legacyTracktionFades } from './tracktion-legacy-fades.ts';
import { compileLegacyMidiNotes, isMidiAllSoundOff, isMidiKeyRelease, isMidiPedal } from './tracktion-legacy-midi-notes.ts';
import { legacyMidiPitchCurve } from './tracktion-legacy-midi-pitch.ts';

// Ordinals of Oscillator::Waves in the pinned Tracktion engine.
const shapes: Readonly<Record<string, number>> = { sine: 1, square: 2, sawtooth: 3, triangle: 4 };
// Extended MidiControllerEvent types in the pinned Tracktion engine.
const programChange = 0x1001;
const aftertouch = 0x1004;
const pitchWheel = 0x1005;
const channelPressure = 0x1007;

interface LegacyInstrument {
	readonly waveform: number;
	readonly program?: number;
}

interface MidiClipProjection {
	readonly groupID: number | undefined;
	readonly nativeBeatAtTime: ((seconds: number) => number) | undefined;
	readonly clipSynth?: boolean;
	readonly crossfades?: ClipCrossfadeRanges | undefined;
	readonly rack?: ReturnType<typeof legacyTracktionClipRack>;
	readonly mix?: ReadonlyMap<number, string> | undefined;
}

export function legacyMidiInstrument(track: AudioTrackLeaf): LegacyInstrument | undefined {
	const data = readMidiTrack(track);
	if (!data) return undefined;
	if (Object.keys(track.opaqueExtensions).some((key) => key !== MIDI_EXTENSION_KEY)) unsupportedMidi('track extensions');
	if (typeof data.instrument !== 'string' || !Object.hasOwn(shapes, data.instrument)) unsupportedMidi('instrument');
	return { waveform: shapes[data.instrument]!, ...(data.program === undefined ? {} : { program: data.program }) };
}

export function legacyMidiInstrumentPlugin(waveform: number, id: number,
	{ mix, bend, panic, exactSwitches }: { mix?: string | undefined; bend?: string | undefined; panic?: boolean; exactSwitches?: boolean } = {}): string {
	return element('PLUGIN', { id, type: '4osc', enabled: true, waveShape1: waveform,
		ampAttack: 0.002, ampRelease: 0.012, ampSustain: 100, masterLevel: -12,
		...(panic && { soundscaperMidiPanic: true }), ...(exactSwitches && { soundscaperMidiSwitches: true }) },
		[mix, bend].join('') || undefined);
}

export function legacyMidiClips(
	project: SoundscaperProject, clip: AudioClipLeaf & Readonly<Record<string, unknown>>, source: AudioSourceLeaf,
	score: MidiClipData, instrument: LegacyInstrument, nextId: () => number,
	{ groupID, nativeBeatAtTime, clipSynth, crossfades, rack, mix }: MidiClipProjection,
): string[] {
	if (clip.reversed || clip.pitchCents || clip.speedRatio !== 1 || clip.stretchToTempo || clip.warpMap
		|| clip.avLinkId || clip.binItemId
		|| Object.keys(clip.opaqueExtensions).some((key) => key !== MIDI_EXTENSION_KEY && key !== MIDI_COMPACT_SCORE_KEY)) {
		unsupportedMidi('clip processing or links');
	}
	const { timelineStartFrame, durationFrames } = resolveRuntimeClipProjection(project, clip);
	const { sampleRate, tempo } = project;
	if (durationFrames * source.sampleRate !== clip.sourceDurationFrames * sampleRate) unsupportedMidi('retimed clip');
	const interchange = score.interchange;
	if (interchange && (interchange.tempos.some((event) => event.frame !== 0 || event.bpm !== tempo.bpm)
		|| interchange.signatures.some((event) => event.frame !== 0 || event.numerator !== tempo.timeSignature.numerator
			|| event.denominator !== tempo.timeSignature.denominator || (event.clocksPerMetronomeClick ?? 24) !== 24
			|| (event.notated32ndNotesPerQuarter ?? 8) !== 8))) unsupportedMidi('interchange tempo or meter');
	const channels = new Map<number, { notes: MidiNote[]; events: MidiFileEvent[] }>();
	const sequenceFor = (number: number) => {
		const existing = channels.get(number);
		if (existing) return existing;
		const sequence = { notes: [], events: [] };
		channels.set(number, sequence);
		return sequence;
	};
	for (const note of score.notes) {
		if ((note.midiPort !== undefined && note.midiPort !== 0)
			|| (note.releaseVelocity !== undefined && note.releaseVelocity !== 0) || note.velocity === 0) unsupportedMidi('note expression');
		sequenceFor(note.channel).notes.push(note);
	}
	for (const event of interchange?.events ?? []) {
		if (isMidiKeyRelease(event) || isMidiPedal(event)) continue;
		if (event.status >= 0xf0 || event.releaseId !== undefined) unsupportedMidi('system or unsupported channel modes');
		sequenceFor(event.status & 0x0f).events.push(event);
	}
	if (!channels.size) sequenceFor(0);
	// Tracktion's Edit counts denominator pulses. The source frames describe wall time.
	const beatPerFrame = tempo.bpm * tempo.timeSignature.denominator / (240 * source.sampleRate);
	const start = timelineStartFrame / sampleRate;
	const offset = clip.sourceStartFrame / source.sampleRate;
	const origin = start - offset;
	const originBeat = nativeBeatAtTime?.(origin) ?? 0;
	const beatAtFrame = (frame: number): number => nativeBeatAtTime
		? nativeBeatAtTime(origin + frame / source.sampleRate) - originBeat
		: frame * beatPerFrame;
	const playableNotes = compileLegacyMidiNotes(score, clip.sourceStartFrame + clip.sourceDurationFrames);
	let noteBytes = 0;
	const sequences = [...channels].map(([channel, { notes, events }]) => {
		let exactSwitches = false;
		const items: string[] = [];
		for (const { note, start: from, end, stopWithoutTail } of playableNotes(channel, notes)) {
			const b = beatAtFrame(from);
			const xml = element('NOTE', { p: note.pitch, b, l: beatAtFrame(end) - b, v: note.velocity, c: 0,
				...(stopWithoutTail && { lift: 127 }) });
			// A single held chord can span many channel-mode changes.
			noteBytes += xml.length + 1;
			if (noteBytes > maximumTracktionEditBytes) unsupportedMidi('note projection exceeding the Edit size limit');
			exactSwitches ||= stopWithoutTail === true;
			items.push(xml);
		}
		if (instrument.program !== undefined && !events.some((event) => (event.status & 0xf0) === 0xc0)) {
			items.push(element('CONTROL', { b: 0, type: programChange, val: instrument.program << 7 }));
		}
		for (const event of events) items.push(controller(event, beatAtFrame(event.frame)));
		return { channel, panic: events.some(isMidiAllSoundOff), exactSwitches, bend: legacyMidiPitchCurve(events, clip, source),
			sequence: element('SEQUENCE', { ver: 1, channelNumber: channel + 1 }, items.join('\n')) };
	});
	const attributes = { start, length: durationFrames / sampleRate, offset, sync: clip.anchor === 'sample' ? 1 : 0,
		...(groupID !== undefined && { groupID }), ...colour(clip.color) };
	if (!clipSynth) return sequences.map(({ channel, sequence }) => element('MIDICLIP',
		{ id: nextId(), name: sequences.length === 1 ? clip.title : `${clip.title} (Ch ${channel + 1})`, ...attributes }, sequence));
	const channelState = sequences.map(({ sequence }, index) => index === 0 ? sequence : element('SOUNDSCAPERMIDICHANNEL', {}, sequence));
	const synths = sequences.map(({ channel, panic, exactSwitches, bend }) =>
		legacyMidiInstrumentPlugin(instrument.waveform, nextId(), { mix: mix?.get(channel), bend, panic, exactSwitches }));
	const fades = midiClipFades(clip, crossfades, durationFrames, sampleRate, offset);
	const gain = legacyTracktionClipEnvelope(clip.envelope, durationFrames, sampleRate, offset, clip.gain) ?? '';
	return [element('MIDICLIP', { id: nextId(), name: clip.title, ...attributes,
		...(sequences.some(sequence => sequence.exactSwitches) && { soundscaperMidiSwitches: true }),
		...(rack && { soundscaperClipRackTail: rack.tail }) },
		[...channelState, ...synths, ...(rack?.plugins ?? []), gain, fades].join('\n'))];
}

function midiClipFades(clip: AudioClipLeaf, crossfades: ClipCrossfadeRanges | undefined, durationFrames: number,
	sampleRate: number, sourceOffset: number): string {
	const { fadeIn, fadeOut, fadeInType, fadeOutType } = legacyTracktionFades(clip, crossfades, durationFrames, sampleRate, sourceOffset);
	return element('SOUNDSCAPERMIDIFADES', { sourceOffset, duration: durationFrames / sampleRate,
		inDuration: fadeIn, outDuration: fadeOut, inLinear: fadeInType === 1, outLinear: fadeOutType === 1,
		inExponent: clip.fadeInShape ?? 1, outExponent: clip.fadeOutShape ?? 1 });
}

function controller(event: MidiFileEvent, b: number): string {
	const [first = 0, second = 0] = event.data;
	switch (event.status & 0xf0) {
		case 0xa0: return element('CONTROL', { b, type: aftertouch, val: second << 7, metadata: first });
		case 0xb0: return first === 121 ? resetControllers(b) : element('CONTROL', { b, type: first, val: second << 7 });
		case 0xc0: return element('CONTROL', { b, type: programChange, val: first << 7 });
		case 0xd0: return element('CONTROL', { b, type: channelPressure, val: first << 7 });
		case 0xe0: return element('CONTROL', { b, type: pitchWheel, val: first | (second << 7) });
		default: return unsupportedMidi('controller event');
	}
}

function resetControllers(b: number): string {
	// JUCE's MPE instrument treats CC121 as All Notes Off. Reset the synth's
	// pedal, pitch wheel and RPN state without releasing any held keys.
	const messages = [[64, 0], [66, 0], [101, 127 << 7], [100, 127 << 7], [pitchWheel, 8192]] as const;
	return messages.map(([type, val]) => element('CONTROL', { b, type, val })).join('\n');
}

function unsupportedMidi(feature: string): never {
	throw new UnsupportedTracktionProjection(`Tracktion project conversion does not support this legacy MIDI ${feature} yet.`);
}
