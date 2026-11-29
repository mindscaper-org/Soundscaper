/* SPDX-License-Identifier: AGPL-3.0-only */

import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';

import type { ClipCrossfadeRanges } from '../common/editor/audio-clip-overlap.ts';
import { MIDI_COMPACT_SCORE_KEY } from '../common/editor/midi-compact-score.ts';
import type { MidiFileEvent } from '../common/editor/midi-file-types.ts';
import { MIDI_EXTENSION_KEY, readMidiTrack, type MidiClipData, type MidiNote } from '../common/editor/midi-model.ts';
import type { AudioClipLeaf, AudioSourceLeaf, AudioTrackLeaf } from '../common/editor/project-media-types.ts';
import { resolveRuntimeClipProjection } from '../common/editor/runtime-clip-projection.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { colour, element } from './tracktion-legacy-edit-xml.ts';
import { legacyTracktionClipEnvelope, legacyTracktionFades } from './tracktion-legacy-fades.ts';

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
}

export function legacyMidiInstrument(track: AudioTrackLeaf): LegacyInstrument | undefined {
	const data = readMidiTrack(track);
	if (!data) return undefined;
	if (Object.keys(track.opaqueExtensions).some((key) => key !== MIDI_EXTENSION_KEY)) unsupportedMidi('track extensions');
	if (typeof data.instrument !== 'string' || !Object.hasOwn(shapes, data.instrument)) unsupportedMidi('instrument');
	return { waveform: shapes[data.instrument]!, ...(data.program === undefined ? {} : { program: data.program }) };
}

export function legacyMidiInstrumentPlugin(waveform: number, id: number): string {
	return element('PLUGIN', { id, type: '4osc', enabled: true, waveShape1: waveform,
		ampAttack: 0.002, ampRelease: 0.012, ampSustain: 100, masterLevel: -12 });
}

export function legacyMidiClips(
	project: SoundscaperProject, clip: AudioClipLeaf & Readonly<Record<string, unknown>>, source: AudioSourceLeaf,
	score: MidiClipData, instrument: LegacyInstrument, nextId: () => number,
	{ groupID, nativeBeatAtTime, clipSynth, crossfades }: MidiClipProjection,
): string[] {
	if (clip.reversed || clip.inverted || clip.pitchCents || clip.speedRatio !== 1 || clip.stretchToTempo || clip.warpMap
		|| clip.effects?.length || clip.avLinkId || clip.binItemId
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
		if (note.onsetStop || (note.midiPort !== undefined && note.midiPort !== 0)
			|| (note.releaseVelocity !== undefined && note.releaseVelocity !== 0) || note.velocity === 0) unsupportedMidi('note expression');
		sequenceFor(note.channel).notes.push(note);
	}
	for (const event of interchange?.events ?? []) {
		if (event.status >= 0xf0 || event.releaseId !== undefined) unsupportedMidi('system or key-release events');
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
	const fades = clipSynth ? midiClipFades(clip, crossfades, durationFrames, sampleRate, offset) : '';
	const gain = legacyTracktionClipEnvelope(clip.envelope, durationFrames, sampleRate, offset, clip.gain) ?? '';
	return [...channels].map(([channel, { notes, events }]) => {
		const items = notes.map(({ pitch, startFrame, durationFrames, velocity }) => {
			const beat = beatAtFrame(startFrame);
			return element('NOTE', { p: pitch, b: beat, l: beatAtFrame(startFrame + durationFrames) - beat, v: velocity, c: 0 });
		});
		if (instrument.program !== undefined && !events.some((event) => (event.status & 0xf0) === 0xc0)) {
			items.push(element('CONTROL', { b: 0, type: programChange, val: instrument.program << 7 }));
		}
		for (const event of events) items.push(controller(event, beatAtFrame(event.frame)));
		const sequence = element('SEQUENCE', { ver: 1, channelNumber: channel + 1 }, items.join('\n'));
		const name = channels.size === 1 ? clip.title : `${clip.title} (Ch ${channel + 1})`;
		const synth = clipSynth ? legacyMidiInstrumentPlugin(instrument.waveform, nextId()) : '';
		return element('MIDICLIP', { id: nextId(), name, start, length: durationFrames / sampleRate,
			...(groupID !== undefined && { groupID }),
			offset, sync: clip.anchor === 'sample' ? 1 : 0, ...colour(clip.color) }, sequence + synth + gain + fades);
	});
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
		case 0xb0: return element('CONTROL', { b, type: first, val: second << 7 });
		case 0xc0: return element('CONTROL', { b, type: programChange, val: first << 7 });
		case 0xd0: return element('CONTROL', { b, type: channelPressure, val: first << 7 });
		case 0xe0: return element('CONTROL', { b, type: pitchWheel, val: first | (second << 7) });
		default: return unsupportedMidi('controller event');
	}
}

function unsupportedMidi(feature: string): never {
	throw new UnsupportedTracktionProjection(`Tracktion project conversion does not support this legacy MIDI ${feature} yet.`);
}
