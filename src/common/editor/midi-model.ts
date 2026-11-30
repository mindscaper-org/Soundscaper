/* SPDX-License-Identifier: AGPL-3.0-only */

import type { MidiFileEvent, MidiFileSignature, MidiFileTempo } from './midi-file-types.ts';
import { normalizeMidiNativeInstrument, type MidiNativeInstrument } from './midi-native-instrument.ts';
import { MIDI_COMPACT_SCORE_KEY, packMidiScore, unpackMidiScore } from './midi-compact-score.ts';

export const MIDI_EXTENSION_KEY = 'soundscaper.midi';
export const MIDI_INSTRUMENTS = ['sine', 'triangle', 'square', 'sawtooth', 'libadlmidi', 'fluidsynth'] as const;
export const MIDI_MAXIMUM_NOTES = 200_000;
export type MidiInstrument = typeof MIDI_INSTRUMENTS[number] | MidiNativeInstrument;

/** Note coordinates are in the fallback source's sample-frame space. */
export interface MidiNote {
	readonly id: string;
	readonly pitch: number;
	readonly startFrame: number;
	readonly durationFrames: number;
	readonly velocity: number;
	/** Release velocity retained from MIDI note-off messages. */
	readonly releaseVelocity?: number;
	/** Parser-owned release bound to this original source onset and causal mode message. */
	readonly onsetStop?: Readonly<{ frame: number; channel: number } & (
		{ kind: 'all-sound-off' } | { kind: 'all-notes-off'; releaseId: string; soundEndFrame: number | null }
	)>;
	/** Authored SMF FF21 destination; explicit zero survives later selector changes. */
	readonly midiPort?: number;
	/** Zero-based MIDI channel, 0–15. */
	readonly channel: number;
}

export interface MidiClipInterchange {
	readonly events: readonly MidiFileEvent[];
	readonly tempos: readonly MidiFileTempo[];
	readonly signatures: readonly MidiFileSignature[];
}

export interface MidiClipData {
	readonly version: 1;
	readonly notes: readonly MidiNote[];
	readonly interchange?: MidiClipInterchange;
}

export type MidiClipPayload = MidiClipData | string;

export interface MidiTrackData {
	readonly version: 1;
	readonly instrument: MidiInstrument;
	/** Authored track channel. Absent on projects saved before track-level channels. */
	readonly channel?: number;
	/** The original zero-based program is retained for MIDI interchange. */
	readonly program?: number;
}

export interface MidiPreviewTarget { readonly clipId: string; readonly noteId?: string }

type Carrier = Readonly<Record<string, unknown>>;
const ABSENT_MIDI_DATA = Symbol('absent-midi-data');

/** Read editable MIDI data without changing the audio fallback or unrelated extensions. */
export function readMidiClip(value: unknown): MidiClipData | null {
	const extensions = carrierExtensions(value);
	const packed = extensions && Object.hasOwn(extensions, MIDI_COMPACT_SCORE_KEY);
	const data = packed ? extensions[MIDI_COMPACT_SCORE_KEY] : legacyCarrierData(extensions);
	if (data === ABSENT_MIDI_DATA) return null;
	if (record(value, 'MIDI clip').kind !== 'audio') throw new TypeError('A MIDI clip requires an audio fallback.');
	if (packed) {
		if (typeof data !== 'string' || Object.hasOwn(extensions, MIDI_EXTENSION_KEY)) throw new TypeError('Invalid compact MIDI carrier.');
		return normalizeMidiClipData(unpackMidiScore(data, MIDI_MAXIMUM_NOTES));
	}
	return normalizeMidiClipData(data);
}

export function readMidiTrack(value: unknown): MidiTrackData | null {
	const data = legacyCarrierData(carrierExtensions(value));
	if (data === ABSENT_MIDI_DATA) return null;
	if (record(value, 'MIDI track').type !== 'audio') throw new TypeError('A MIDI track requires an audio track fallback.');
	return normalizeMidiTrackData(data);
}

export function isMidiClip(value: unknown): boolean {
	try { return readMidiClip(value) !== null; } catch { return false; }
}

export function isMidiTrack(value: unknown): boolean {
	try { return readMidiTrack(value) !== null; } catch { return false; }
}

export function withMidiClipData<Value extends Carrier>(value: Value, data: MidiClipPayload, compact = false): Value {
	const payload = typeof data === 'string' ? data : serializeMidiClipData(data, compact || hasCompactMidiScore(value));
	const extensions = value.opaqueExtensions === undefined ? {} : { ...record(value.opaqueExtensions, 'opaqueExtensions') };
	delete extensions[MIDI_COMPACT_SCORE_KEY];
	delete extensions[MIDI_EXTENSION_KEY];
	extensions[typeof payload === 'string' ? MIDI_COMPACT_SCORE_KEY : MIDI_EXTENSION_KEY] = payload;
	return { ...value, opaqueExtensions: extensions };
}

export function hasCompactMidiScore(value: unknown): boolean {
	const extensions = carrierExtensions(value);
	return extensions !== null && Object.hasOwn(extensions, MIDI_COMPACT_SCORE_KEY);
}

/** Identify score carriers without decoding their notes. */
export function hasMidiClipData(value: unknown): boolean {
	const extensions = carrierExtensions(value);
	return extensions !== null && (Object.hasOwn(extensions, MIDI_COMPACT_SCORE_KEY) || Object.hasOwn(extensions, MIDI_EXTENSION_KEY));
}

export function serializeMidiClipData(data: MidiClipData, compact = false): MidiClipPayload {
	return packMidiScore(normalizeMidiClipData(data), compact);
}

export function withMidiTrackData<Value extends Carrier>(value: Value, data: MidiTrackData): Value {
	return withCarrierData(value, serializeMidiTrackData(data));
}

export function serializeMidiTrackData(data: MidiTrackData) {
	const normalized = normalizeMidiTrackData(data);
	// Older beta readers retain their understood waveform and the saved PCM.
	return typeof normalized.instrument === 'string' ? normalized
		: { ...normalized, instrument: 'triangle' as const, nativeInstrument: normalized.instrument };
}

/** A destructive audio edit makes its resulting waveform the authoritative content. */
export function removeMidiClipData<Value extends Carrier>(value: Value): Value {
	const extensions = value.opaqueExtensions === undefined ? {} : record(value.opaqueExtensions, 'opaqueExtensions');
	if (!Object.hasOwn(extensions, MIDI_EXTENSION_KEY) && !Object.hasOwn(extensions, MIDI_COMPACT_SCORE_KEY)) return value;
	const retained = { ...extensions };
	delete retained[MIDI_EXTENSION_KEY];
	delete retained[MIDI_COMPACT_SCORE_KEY];
	return { ...value, opaqueExtensions: retained };
}

export function normalizeMidiNote(value: unknown): MidiNote {
	const input = record(value, 'MIDI note');
	if (typeof input.id !== 'string' || !input.id.trim() || input.id.length > 512) {
		throw new TypeError('MIDI note.id must be a non-empty bounded string.');
	}
	const startFrame = integer(input.startFrame, 0, Number.MAX_SAFE_INTEGER, 'MIDI note.startFrame');
	const durationFrames = integer(input.durationFrames, 1, Number.MAX_SAFE_INTEGER, 'MIDI note.durationFrames');
	if (!Number.isSafeInteger(startFrame + durationFrames)) throw new RangeError('MIDI note end exceeds the frame range.');
	const channel = integer(input.channel ?? 0, 0, 15, 'MIDI note.channel');
	const onsetStop = normalizeOnsetStop(input.onsetStop, startFrame, channel);
	return {
		id: input.id,
		pitch: integer(input.pitch, 0, 127, 'MIDI note.pitch'),
		startFrame,
		durationFrames,
		velocity: integer(input.velocity, 0, 127, 'MIDI note.velocity'),
		...(input.releaseVelocity === undefined ? {} : { releaseVelocity: integer(input.releaseVelocity, 0, 127, 'MIDI note.releaseVelocity') }),
		...(input.midiPort === undefined ? {} : { midiPort: integer(input.midiPort, 0, 255, 'MIDI note.midiPort') }),
		channel, ...(onsetStop ? { onsetStop } : {}),
	};
}

function normalizeOnsetStop(value: unknown, frame: number, channel: number): MidiNote['onsetStop'] {
	if (value === undefined) return undefined;
	const stop = record(value, 'MIDI note.onsetStop');
	const stopFrame = integer(stop.frame, 0, Number.MAX_SAFE_INTEGER, 'MIDI note.onsetStop.frame');
	const stopChannel = integer(stop.channel, 0, 15, 'MIDI note.onsetStop.channel');
	const keyRelease = stop.kind === 'all-notes-off';
	if ((!keyRelease && stop.kind !== 'all-sound-off') || stopFrame !== frame || stopChannel !== channel
		|| Object.keys(stop).some(key => !['kind', 'frame', 'channel', ...(keyRelease ? ['releaseId', 'soundEndFrame'] : [])].includes(key))) {
		throw new RangeError('MIDI note.onsetStop must name its original onset and channel.');
	}
	return keyRelease ? { kind: 'all-notes-off', frame: stopFrame, channel: stopChannel, releaseId: midiReleaseId(stop.releaseId),
		soundEndFrame: stop.soundEndFrame === null ? null : integer(stop.soundEndFrame, frame, Number.MAX_SAFE_INTEGER, 'MIDI note.onsetStop.soundEndFrame') }
		: { kind: 'all-sound-off', frame: stopFrame, channel: stopChannel };
}

function midiReleaseId(value: unknown): string {
	if (typeof value !== 'string' || !value || value.length > 2048) throw new RangeError('Invalid MIDI onset-stop release ID.');
	return value;
}
function editedMidiNote(previous: MidiNote, changes: Partial<MidiNote>): MidiNote {
	const next = { ...previous, ...changes, id: previous.id };
	next.onsetStop = next.startFrame === previous.startFrame && next.channel === previous.channel
		? previous.onsetStop : undefined;
	return normalizeMidiNote(next);
}

export function normalizeMidiNotes(value: unknown): readonly MidiNote[] {
	const input = boundedArray(value, MIDI_MAXIMUM_NOTES, 'MIDI notes');
	const notes = input.map(normalizeMidiNote);
	if (new Set(notes.map(note => note.id)).size !== notes.length) throw new RangeError('MIDI notes contain duplicate IDs.');
	return notes;
}

export function normalizeMidiClipData(value: unknown): MidiClipData {
	const input = versionedData(value, 'MIDI clip');
	return {
		version: 1,
		notes: normalizeMidiNotes(input.notes),
		...(input.interchange === undefined ? {} : { interchange: normalizeInterchange(input.interchange) }),
	};
}

export function normalizeMidiTrackData(value: unknown): MidiTrackData {
	const input = versionedData(value, 'MIDI track');
	const selected = input.nativeInstrument ?? input.instrument;
	const instrument = typeof selected === 'object' ? normalizeMidiNativeInstrument(selected) : selected;
	if (typeof instrument === 'string' && !MIDI_INSTRUMENTS.includes(instrument as typeof MIDI_INSTRUMENTS[number])) throw new RangeError('MIDI track.instrument is unsupported.');
	if (!instrument || typeof instrument !== 'string' && typeof instrument !== 'object') throw new RangeError('MIDI track.instrument is unsupported.');
	return {
		version: 1,
		instrument: instrument as MidiInstrument,
		...(input.channel === undefined ? {} : { channel: integer(input.channel, 0, 15, 'MIDI track.channel') }),
		...(input.program === undefined ? {} : { program: integer(input.program, 0, 127, 'MIDI track.program') }),
	};
}

export function addMidiNoteData(data: MidiClipData, note: MidiNote): MidiClipData {
	const authored = { ...note }; delete authored.onsetStop;
	return normalizeMidiClipData({ ...data, notes: [...data.notes, authored] });
}

export function updateMidiNoteData(
	data: MidiClipData,
	noteId: string,
	updates: Partial<Omit<MidiNote, 'id'>>,
): MidiClipData {
	if (!data.notes.some(note => note.id === noteId)) throw new ReferenceError(`MIDI note ${noteId} is missing.`);
	return normalizeMidiClipData({
		...data,
		notes: data.notes.map(note => note.id === noteId ? editedMidiNote(note, updates) : note),
	});
}

/** Validate one gesture without cloning the whole clip for every selected note. */
export function updateMidiNotesData(
	data: MidiClipData,
	updates: readonly Readonly<{ id: string; changes: Partial<MidiNote> }>[],
): MidiClipData {
	if (!updates.length) return data;
	if (updates.length === 1) return updateMidiNoteData(data, updates[0]!.id, updates[0]!.changes);
	const notes = new Map(data.notes.map(note => [note.id, note]));
	for (const { id, changes } of updates) {
		const previous = notes.get(id);
		if (!previous) throw new ReferenceError(`MIDI note ${id} is missing.`);
		// Validate each step, including repeated edits to one note, before publishing the batch.
		notes.set(id, editedMidiNote(previous, changes));
	}
	return normalizeMidiClipData({ ...data, notes: data.notes.map(note => notes.get(note.id)!) });
}

export function removeMidiNoteData(data: MidiClipData, noteIds: readonly string[]): MidiClipData {
	const removed = new Set(noteIds);
	return normalizeMidiClipData({ ...data, notes: data.notes.filter(note => !removed.has(note.id)) });
}

/** Persisted admission checks carriers even if the beta editor is never opened. */
export function validateProjectMidiCarriers(project: Readonly<{
	tracks: readonly unknown[];
	clips: readonly unknown[];
	binClips?: readonly unknown[];
	sources?: readonly Readonly<Record<string, unknown>>[];
}>): void {
	for (const track of project.tracks) readMidiTrack(track);
	const sources = project.sources;
	let sourceIndex: Map<unknown, Readonly<Record<string, unknown>>> | undefined;
	let nextSource = 0;
	for (const clip of [...project.clips, ...project.binClips ?? []]) {
		const midi = readMidiClip(clip);
		if (!midi || !sources) continue;
		sourceIndex ??= new Map();
		const sourceId = record(clip, 'MIDI clip').sourceId;
		while (!sourceIndex.has(sourceId) && nextSource < sources.length) {
			const candidate = sources[nextSource++]!;
			const id = candidate.id;
			if (!Number.isNaN(id) && !sourceIndex.has(id)) sourceIndex.set(id, candidate);
		}
		const source = sourceIndex.get(sourceId);
		if (!source || source.kind !== 'audio' || midi.notes.some(note => note.startFrame + note.durationFrames > Number(source.frameCount))) {
			throw new RangeError('MIDI notes require a complete audio fallback source.');
		}
	}
}

function legacyCarrierData(extensions: Carrier | null): unknown {
	return extensions && Object.hasOwn(extensions, MIDI_EXTENSION_KEY)
		? extensions[MIDI_EXTENSION_KEY]
		: ABSENT_MIDI_DATA;
}

function carrierExtensions(value: unknown): Carrier | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const extensions = (value as Carrier).opaqueExtensions;
	return extensions && typeof extensions === 'object' && !Array.isArray(extensions) ? extensions as Carrier : null;
}

function withCarrierData<Value extends Carrier>(value: Value, data: MidiTrackData): Value {
	const extensions = value.opaqueExtensions === undefined ? {} : record(value.opaqueExtensions, 'opaqueExtensions');
	return { ...value, opaqueExtensions: { ...extensions, [MIDI_EXTENSION_KEY]: data } };
}

function normalizeInterchange(value: unknown): MidiClipInterchange {
	const input = record(value, 'MIDI interchange');
	const events = boundedArray(input.events, 1_000_000, 'MIDI interchange.events').map(value => {
		const event = record(value, 'MIDI event');
		const status = integer(event.status, 0x80, 0xff, 'MIDI event.status');
		const conductor = event.conductor;
		const textChannel = event.textChannel;
		if (textChannel !== undefined && (status !== 255 || ![1, 2, 4, 5, 6, 7, 8, 9].includes(Number(event.metaType))
			|| textChannel !== null && (typeof textChannel !== 'number' || !Number.isSafeInteger(textChannel) || textChannel < 0 || textChannel > 15))) throw new RangeError('Invalid MIDI text channel provenance.');
		if (conductor !== undefined && (typeof conductor !== 'boolean' || status !== 255 || event.metaType !== 0x54)) {
			throw new RangeError('Invalid MIDI event.conductor provenance.');
		}
		const data = boundedArray(event.data, 1_048_576, 'MIDI event.data').map(byte => integer(byte, 0, status < 0xf0 ? 127 : 255, 'MIDI event byte'));
		if (event.releaseId !== undefined && ((status & 240) !== 176 || ![123, 124, 125, 126, 127].includes(data[0]!))) {
			throw new RangeError('Invalid MIDI key-release provenance.');
		}
		if (status < 0xf0) {
			const type = status & 0xf0;
			if (type === 0x80 || type === 0x90 || data.length !== (type === 0xc0 || type === 0xd0 ? 1 : 2)) {
				throw new RangeError('Invalid auxiliary MIDI channel event.');
			}
		} else if (status === 0xff) integer(event.metaType, 0, 127, 'MIDI event.metaType');
		else if (status !== 0xf0 && status !== 0xf7) throw new RangeError('Unsupported MIDI system event.');
		return {
			frame: integer(event.frame, 0, Number.MAX_SAFE_INTEGER, 'MIDI event.frame'),
			status,
			data,
			...(event.metaType === undefined ? {} : { metaType: integer(event.metaType, 0, 127, 'MIDI event.metaType') }),
			...(conductor === undefined ? {} : { conductor }),
			...(textChannel === undefined ? {} : { textChannel }),
			...(event.releaseId === undefined ? {} : { releaseId: midiReleaseId(event.releaseId) }),
		};
	});
	const tempos = boundedArray(input.tempos, 100_000, 'MIDI interchange.tempos').map(value => {
		const tempo = record(value, 'MIDI tempo');
		const bpm = Number(tempo.bpm);
		if (!Number.isFinite(bpm) || bpm <= 0 || bpm > 60_000_000) throw new RangeError('MIDI tempo.bpm must be positive.');
		return { frame: integer(tempo.frame, 0, Number.MAX_SAFE_INTEGER, 'MIDI tempo.frame'), bpm };
	});
	const signatures = boundedArray(input.signatures, 100_000, 'MIDI interchange.signatures').map(value => {
		const signature = record(value, 'MIDI signature');
		const denominator = integer(signature.denominator, 1, 2 ** 30, 'MIDI signature.denominator');
		if ((denominator & (denominator - 1)) !== 0) throw new RangeError('MIDI signature.denominator must be a power of two.');
		return {
			frame: integer(signature.frame, 0, Number.MAX_SAFE_INTEGER, 'MIDI signature.frame'),
			numerator: integer(signature.numerator, 1, 255, 'MIDI signature.numerator'),
			denominator,
			...(signature.clocksPerMetronomeClick === undefined ? {} : {
				clocksPerMetronomeClick: integer(signature.clocksPerMetronomeClick, 0, 255, 'MIDI signature.clocksPerMetronomeClick'),
			}),
			...(signature.notated32ndNotesPerQuarter === undefined ? {} : {
				notated32ndNotesPerQuarter: integer(signature.notated32ndNotesPerQuarter, 0, 255, 'MIDI signature.notated32ndNotesPerQuarter'),
			}),
		};
	});
	return { events, tempos, signatures };
}

function versionedData(value: unknown, name: string): Carrier {
	const data = record(value, name);
	if (data.version !== 1) throw new RangeError(`${name} has an unsupported version.`);
	return data;
}

function record(value: unknown, name: string): Carrier {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${name} must be an object.`);
	return value as Carrier;
}

function integer(value: unknown, minimum: number, maximum: number, name: string): number {
	if (!Number.isSafeInteger(value) || Object.is(value, -0) || Number(value) < minimum || Number(value) > maximum) {
		throw new RangeError(`${name} must be an integer from ${String(minimum)} to ${String(maximum)}.`);
	}
	return Number(value);
}

function boundedArray(value: unknown, maximum: number, name: string): readonly unknown[] {
	if (!Array.isArray(value) || value.length > maximum) throw new RangeError(`${name} must be an array with at most ${String(maximum)} entries.`);
	return value;
}
