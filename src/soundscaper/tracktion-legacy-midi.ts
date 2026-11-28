/* SPDX-License-Identifier: AGPL-3.0-only */

import { MIDI_COMPACT_SCORE_KEY } from '../common/editor/midi-compact-score.ts';
import { MIDI_EXTENSION_KEY, readMidiTrack, type MidiClipData, type MidiNote } from '../common/editor/midi-model.ts';
import type { AudioClipLeaf, AudioSourceLeaf, AudioTrackLeaf } from '../common/editor/project-media-types.ts';
import { resolveRuntimeClipProjection } from '../common/editor/runtime-clip-projection.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { colour, element } from './tracktion-legacy-edit-xml.ts';

// Ordinals of Oscillator::Waves in the pinned Tracktion engine.
const shapes: Readonly<Record<string, number>> = { sine: 1, square: 2, sawtooth: 3, triangle: 4 };

export function legacyMidiWaveform(track: AudioTrackLeaf): number | undefined {
	const data = readMidiTrack(track);
	if (!data) return undefined;
	if (Object.keys(track.opaqueExtensions).some((key) => key !== MIDI_EXTENSION_KEY)) unsupportedMidi('track extensions');
	if (data.program !== undefined || typeof data.instrument !== 'string' || !Object.hasOwn(shapes, data.instrument)) {
		unsupportedMidi('instrument or program');
	}
	return shapes[data.instrument];
}

export function legacyMidiInstrumentPlugin(waveform: number, id: number): string {
	return element('PLUGIN', { id, type: '4osc', enabled: true, waveShape1: waveform,
		ampAttack: 0.002, ampRelease: 0.012, ampSustain: 100, masterLevel: -12 });
}

export function legacyMidiClips(
	project: SoundscaperProject, clip: AudioClipLeaf & Readonly<Record<string, unknown>>, source: AudioSourceLeaf,
	score: MidiClipData, nextId: () => number,
): string[] {
	if (clip.reversed || clip.inverted || clip.pitchCents || clip.speedRatio !== 1 || clip.stretchToTempo || clip.warpMap
		|| clip.gain !== 1 || clip.envelope.length || clip.fadeInFrames || clip.fadeOutFrames || clip.effects?.length
		|| clip.groupId || clip.avLinkId || clip.binItemId
		|| Object.keys(clip.opaqueExtensions).some((key) => key !== MIDI_EXTENSION_KEY && key !== MIDI_COMPACT_SCORE_KEY)) {
		unsupportedMidi('clip processing or links');
	}
	if (score.interchange && (score.interchange.events.length || score.interchange.tempos.length || score.interchange.signatures.length)) {
		unsupportedMidi('interchange events');
	}
	const { timelineStartFrame, durationFrames } = resolveRuntimeClipProjection(project, clip);
	const { sampleRate, tempo } = project;
	if (durationFrames * source.sampleRate !== clip.sourceDurationFrames * sampleRate) unsupportedMidi('retimed clip');
	const notesByChannel = new Map<number, MidiNote[]>();
	for (const note of score.notes) {
		if (note.onsetStop || (note.midiPort !== undefined && note.midiPort !== 0)
			|| (note.releaseVelocity !== undefined && note.releaseVelocity !== 0) || note.velocity === 0) unsupportedMidi('note expression');
		let notes = notesByChannel.get(note.channel);
		if (!notes) {
			notes = [];
			notesByChannel.set(note.channel, notes);
		}
		notes.push(note);
	}
	if (!notesByChannel.size) notesByChannel.set(0, []);
	const beatPerFrame = tempo.bpm / (60 * source.sampleRate);
	return [...notesByChannel].map(([channel, notes]) => {
		const sequence = element('SEQUENCE', { ver: 1, channelNumber: channel + 1 }, notes.map((note) =>
			element('NOTE', { p: note.pitch, b: note.startFrame * beatPerFrame, l: note.durationFrames * beatPerFrame, v: note.velocity, c: 0 }),
		).join('\n'));
		const name = notesByChannel.size === 1 ? clip.title : `${clip.title} (Ch ${channel + 1})`;
		return element('MIDICLIP', { id: nextId(), name, start: timelineStartFrame / sampleRate, length: durationFrames / sampleRate,
			offset: clip.sourceStartFrame / source.sampleRate, sync: clip.anchor === 'sample' ? 1 : 0, ...colour(clip.color) }, sequence);
	});
}

function unsupportedMidi(feature: string): never {
	throw new Error(`Tracktion project conversion does not support this legacy MIDI ${feature} yet.`);
}
