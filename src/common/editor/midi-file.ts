/* SPDX-License-Identifier: AGPL-3.0-only */

import { writeMidi, type MidiEvent } from 'midi-file';
import type { MidiNote } from './midi-model.ts';
import {
	MIDI_FILE_MAX_BYTES, MIDI_FILE_MAX_EVENTS, MIDI_FILE_MAX_TRACKS,
	midiFileInteger, midiFileSampleRate, validateMidiFileDocument,
	type MidiFileDocument, type MidiFileEvent, type MidiFileReadOptions, type MidiFileSignature, type MidiFileTempo,
} from './midi-file-types.ts';
import { createMidiFileWriteClock } from './midi-file-write-clock.ts';
import { midiFileNoteReleaseId, midiFileNoteReleases } from './midi-file-note-releases.ts';
import { createMidiFileNoteOrderGuard } from './midi-file-note-order.ts';
import { midiWireEvent, readMidiWire } from './midi-file-wire.ts';
import { roundRational } from './timeline-time.ts';
import { assertMidiFileProgramOrder, assertMidiFileWrittenProgramOrder, midiFileNoteDestinations } from './midi-file-destinations.ts';
import { midiPortEvents, midiTextChannelEvents, type MidiPortTickEvent as TickEvent } from './midi-file-port-events.ts';

const textEncoder = new TextEncoder();

export function parseMidiFile(input: Uint8Array | ArrayBuffer, options: MidiFileReadOptions = {}): MidiFileDocument {
	const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
	if (bytes.length > MIDI_FILE_MAX_BYTES) throw new RangeError('MIDI file exceeds the 16 MiB import limit.');
	const sampleRate = midiFileSampleRate(options.sampleRate);
	const { format, division, tracks } = readMidiWire(bytes);
	if (!division) throw new RangeError('Invalid MIDI time division.');
	if (options.tickToFrame && division & 0x8000) throw new RangeError('A session MIDI source must use PPQ timing.');
	if (division & 0x8000) smpteFrame(0, division, sampleRate);
	const tempoEvents = tracks.flatMap(track => track.events).filter(event => event.metaType === 81).sort((a, b) => a.tick - b.tick);
	const tempos: MidiFileTempo[] = [{ frame: 0, bpm: 120 }];
	const tickDenominator = BigInt(division) * 1_000_000n;
	const tickSegments = [{ tick: 0, numerator: 0n, sampleMicros: 500_000n * BigInt(sampleRate) }];
	for (const event of tempoEvents) {
		if (event.data.length !== 3) throw new RangeError('Invalid MIDI tempo event.');
		const micros = event.data[0]! * 65_536 + event.data[1]! * 256 + event.data[2]!;
		if (!micros) throw new RangeError('Invalid zero MIDI tempo.');
		const previous = tickSegments[tickSegments.length - 1]!;
		const numerator = previous.numerator + BigInt(event.tick - previous.tick) * previous.sampleMicros;
		const frame = division & 0x8000 ? smpteFrame(event.tick, division, sampleRate)
			: roundRational(numerator, tickDenominator, 'point');
		const segment = { tick: event.tick, numerator, sampleMicros: BigInt(micros) * BigInt(sampleRate) };
		const tempo = { frame, bpm: 60_000_000 / micros };
		if (segment.tick === previous.tick) { tickSegments[tickSegments.length - 1] = segment; tempos[tempos.length - 1] = tempo; }
		else { tickSegments.push(segment); tempos.push(tempo); }
	}
	const tickToFrame = (tick: number): number => {
		if (options.tickToFrame) return midiFileInteger(options.tickToFrame(tick, division), 0, Number.MAX_SAFE_INTEGER, 'session event frame');
		if (division & 0x8000) return smpteFrame(tick, division, sampleRate);
		let low = 0;
		let high = tickSegments.length;
		while (low + 1 < high) { const middle = Math.floor((low + high) / 2); if (tickSegments[middle]!.tick <= tick) low = middle; else high = middle; }
		const segment = tickSegments[low]!;
		return roundRational(segment.numerator + BigInt(tick - segment.tick) * segment.sampleMicros, tickDenominator, 'point');
	};
	const signatures: MidiFileSignature[] = [];
	const releases = midiFileNoteReleases(tracks, tickToFrame);
	assertMidiFileProgramOrder(tracks, tickToFrame, releases, () => createMidiFileWriteClock(tempos, sampleRate, 9600).tick);
	const result = tracks.map((track, trackIndex) => {
		const notes: MidiNote[] = [];
		const events: MidiFileEvent[] = [];
		let noteIndex = 0;
		const hasTextChannels = track.events.some(event => event.metaType === 32 && event.data.length === 1 && event.data[0]! <= 15);
		let textChannel: number | null = null;
		const hasPorts = track.events.some(event => event.metaType === 0x21 && event.data.length === 1);
		let port = 0;
		const finish = (start: TickEvent, endTick: number, releaseVelocity = 0, allSoundOff = false,
			allNotesOff?: Readonly<{ id: string; soundEndTick: number | null }>): void => {
			const startFrame = tickToFrame(start.tick);
			const endFrame = tickToFrame(endTick);
			const stop = allNotesOff ? { kind: 'all-notes-off' as const, frame: startFrame, channel: start.status & 15,
				releaseId: allNotesOff.id, soundEndFrame: allNotesOff.soundEndTick === null ? null : tickToFrame(allNotesOff.soundEndTick) }
				: allSoundOff ? { kind: 'all-sound-off' as const, frame: startFrame, channel: start.status & 15 } : null;
			notes.push({ id: `midi-${trackIndex}-${noteIndex++}`, pitch: start.data[0]!, channel: start.status & 15,
				velocity: start.data[1]!, startFrame, durationFrames: Math.max(1, endFrame - startFrame),
				...(releaseVelocity ? { releaseVelocity } : {}),
				...(hasPorts ? { midiPort: port } : {}),
				...(stop && endFrame === startFrame ? { onsetStop: stop } : {}) });
		};
		for (const [order, event] of track.events.entries()) {
			const type = event.status & 240;
			if (event.status < 240) textChannel = null;
			else if (event.metaType === 32 && event.data.length === 1 && event.data[0]! <= 15) textChannel = event.data[0]!;
			if (event.metaType === 0x21 && event.data.length === 1) port = event.data[0]!;
			if (event.metaType === 81) continue;
			if (event.metaType === 88) {
				if (event.data.length !== 4 || event.data[1]! > 30 || !event.data[0]) throw new RangeError('Invalid MIDI time signature.');
				signatures.push({ frame: tickToFrame(event.tick), numerator: event.data[0]!, denominator: 2 ** event.data[1]!,
					...(event.data[2] === 24 ? {} : { clocksPerMetronomeClick: event.data[2]! }),
					...(event.data[3] === 8 ? {} : { notated32ndNotesPerQuarter: event.data[3]! }) });
			} else if (type === 128 || type === 144) {
				if (type === 144 && event.data[1]) {
					const release = releases.get(event);
					finish(event, release?.tick ?? track.endTick, release?.velocity ?? 0, release?.allSoundOff, release?.allNotesOff);
				}
			} else {
				events.push({ frame: tickToFrame(event.tick), status: event.status, data: event.data, ...(event.metaType === undefined ? {} : { metaType: event.metaType }),
					...(type === 176 && [123, 124, 125, 126, 127].includes(event.data[0]!) ? { releaseId: midiFileNoteReleaseId(trackIndex, order) } : {}),
					...(hasTextChannels && event.status === 255 && [1, 2, 4, 5, 6, 7, 8, 9].includes(event.metaType ?? -1) ? { textChannel } : {}),
					...(event.metaType === 0x54 ? { conductor: format === 0 || trackIndex === 0 } : {}) });
			}
		}
		notes.sort((a, b) => a.startFrame - b.startFrame || a.pitch - b.pitch);
		return { name: track.name, notes, durationFrames: tickToFrame(track.endTick), ...(events.length ? { events } : {}),
			...(!track.named && track.events.length && track.events.every(event => event.metaType === 81 || event.metaType === 88) ? { conductorOnly: true as const } : {}),
			...(notes.length ? { noteDestinations: midiFileNoteDestinations(track.events) } : {}) };
	});
	if (!signatures.some(signature => signature.frame === 0)) signatures.unshift({ frame: 0, numerator: 4, denominator: 4 });
	const document = { sampleRate, tracks: result, tempos, signatures: signatures.sort((a, b) => a.frame - b.frame) };
	validateMidiFileDocument(document);
	return document;
}

function smpteFrame(tick: number, division: number, sampleRate: number): number {
	const code = 256 - (division >> 8);
	const ticksPerFrame = division & 255;
	if (![24, 25, 29, 30].includes(code) || !ticksPerFrame) throw new RangeError('Invalid MIDI SMPTE time division.');
	return roundRational(BigInt(tick) * BigInt(sampleRate) * (code === 29 ? 1001n : 1n),
		BigInt(code === 29 ? 30_000 : code) * BigInt(ticksPerFrame), 'point');
}

function writeTrack(events: readonly TickEvent[], endTick: number | undefined, paddingBudget: { remaining: number },
	observe?: (event: TickEvent) => void): MidiEvent[] {
	const result: MidiEvent[] = [];
	let previous = 0;
	let multipartSysex = false;
	const delta = (tick: number): number => {
		midiFileInteger(tick, 0, Number.MAX_SAFE_INTEGER, 'event tick');
		while (tick - previous > 0x0fffffff) {
			if (paddingBudget.remaining-- <= 0) throw new RangeError('MIDI export exceeds the reader event limit.');
			// An empty F7 escape transmits no MIDI bytes and only advances the SMF clock.
			result.push({ type: 'endSysEx', deltaTime: 0x0fffffff, data: [] });
			previous += 0x0fffffff;
		}
		const elapsed = tick - previous;
		previous = tick;
		return elapsed;
	};
	const ordered = [...events].sort((a, b) => a.tick - b.tick || (a.frame ?? 0) - (b.frame ?? 0) || eventOrder(a) - eventOrder(b));
	for (const event of midiTextChannelEvents(midiPortEvents(ordered, paddingBudget), paddingBudget)) {
		observe?.(event);
		if (event.status === 240) {
			if (multipartSysex) throw new RangeError('MIDI export interrupts an incomplete multipart System Exclusive message.');
			multipartSysex = event.data.at(-1) !== 247;
		} else if (event.status === 247 && multipartSysex && event.data.at(-1) === 247) multipartSysex = false;
		const deltaTime = delta(event.tick);
		result.push(midiWireEvent(event, deltaTime));
	}
	if (multipartSysex) throw new RangeError('MIDI export ends with an incomplete multipart System Exclusive message.');
	const deltaTime = delta(Math.max(previous, endTick ?? previous));
	result.push({ type: 'endOfTrack', deltaTime });
	return result;
}

function eventOrder(event: TickEvent): number {
	if (event.order !== undefined) return event.order;
	const type = event.status & 240;
	// Match the frame renderer: apply setup first, release old keys, then retrigger.
	return type === 128 ? 1 : type === 144 ? 2 : 0;
}

function uint32Bytes(value: number): number[] { return [value >>> 24, value >>> 16 & 255, value >>> 8 & 255, value & 255]; }

export function writeMidiFile(document: MidiFileDocument): Uint8Array<ArrayBuffer> {
	validateMidiFileDocument(document);
	const needsConductor = document.tempos.length > 0 || document.signatures.length > 0
		|| document.tracks.some(track => track.events?.some(event => event.status === 255 && event.metaType === 0x54));
	const separateConductor = needsConductor && document.tracks.length < MIDI_FILE_MAX_TRACKS;
	const offsets = conductorSmpteOffsets(document, separateConductor);
	let eventCount = document.tempos.length + document.signatures.length + offsets.length + (separateConductor ? 1 : 0);
	for (const track of document.tracks) {
		eventCount += track.notes.length * 2 + 2;
		if (track.program !== undefined && !track.events?.some(event => (event.status & 240) === 192)) eventCount += 1;
		for (const event of track.events ?? []) if (writtenAuxiliaryEvent(event)) eventCount += 1;
	}
	if (eventCount > MIDI_FILE_MAX_EVENTS) throw new RangeError('MIDI export exceeds the reader event limit.');
	const paddingBudget = { remaining: MIDI_FILE_MAX_EVENTS - eventCount };
	const division = 9600;
	const clock = createMidiFileWriteClock(document.tempos, document.sampleRate, division);
	const tick = clock.tick;
	assertMidiFileWrittenProgramOrder(document, tick);
	const conductor: TickEvent[] = clock.tempos.map(tempo => ({ tick: tempo.tick, status: 255, metaType: 81, data: uint32Bytes(tempo.micros).slice(1) }));
	for (const signature of document.signatures) conductor.push({ tick: tick(signature.frame), status: 255, metaType: 88,
		data: [signature.numerator, Math.log2(signature.denominator), signature.clocksPerMetronomeClick ?? 24, signature.notated32ndNotesPerQuarter ?? 8] });
	for (const offset of offsets) conductor.push({ ...offset, tick: 0 });
	const count = document.tracks.length + (separateConductor ? 1 : 0);
	const tracks: MidiEvent[][] = [];
	if (separateConductor) tracks.push(writeTrack(conductor, undefined, paddingBudget));
	for (const [index, track] of document.tracks.entries()) {
		const noteOrder = createMidiFileNoteOrderGuard();
		const events: TickEvent[] = [{ tick: 0, status: 255, metaType: 3, data: [...textEncoder.encode(track.name)] }];
		const auxiliary = (track.events ?? []).filter(writtenAuxiliaryEvent);
		const stops = new Map<string, number>();
		const keyReleases = new Map<string, number>();
		let port = 0;
		for (const [position, event] of auxiliary.entries()) {
			if (event.status === 255 && event.metaType === 0x21 && event.data.length === 1) port = event.data[0]!;
			const order = (position + 1) / (auxiliary.length + 1);
			events.push({ ...event, tick: tick(event.frame), order });
			if ((event.status & 240) === 176 && event.data[0] === 120) {
				const key = `${event.frame}:${event.status & 15}:${port}`;
				if (!stops.has(key)) stops.set(key, order - 0.5 / (auxiliary.length + 1));
			} else if (event.releaseId !== undefined) {
				const key = `${event.releaseId}:${event.frame}:${event.status & 15}:${port}`;
				keyReleases.set(key, keyReleases.has(key) ? Number.NaN : order - 0.5 / (auxiliary.length + 1));
			}
		}
		if (!separateConductor && index === 0) for (const event of conductor) events.push(event);
		if (track.program !== undefined && !track.events?.some(event => (event.status & 240) === 192)) {
			events.push({ tick: 0, status: 192 | (track.channel ?? 0), data: [track.program] });
		}
		for (const note of track.notes) {
			if (note.velocity === 0) throw new RangeError('A zero-velocity MIDI note cannot be exported as a sounding note. Raise its velocity or delete it.');
			const identity = `${note.startFrame}:${note.channel}:${note.midiPort ?? 0}`;
			const stopOrder = note.onsetStop?.kind === 'all-notes-off' ? keyReleases.get(`${note.onsetStop.releaseId}:${identity}`)
				: note.onsetStop ? stops.get(identity) : undefined;
			if (note.onsetStop && (stopOrder === undefined || !Number.isFinite(stopOrder))) throw new RangeError('MIDI export cannot preserve a same-frame panic without its unambiguous local causal event. Save the native project.');
			const on = { tick: tick(note.startFrame), frame: note.startFrame, status: 144 | note.channel, data: [note.pitch, note.velocity], midiPort: note.midiPort, ...(stopOrder === undefined ? {} : { order: stopOrder }) };
			const end = note.onsetStop ? on.tick : Math.max(on.tick, tick(note.startFrame + note.durationFrames));
			// Coincident ordinary pairs retain insertion order; old key releases still precede retriggers.
			const off = { tick: end, frame: note.onsetStop ? note.startFrame : note.startFrame + note.durationFrames, status: 128 | note.channel, data: [note.pitch, note.releaseVelocity ?? 0], midiPort: note.midiPort,
				...(!note.onsetStop && end === on.tick ? { order: eventOrder(on) } : {}) };
			noteOrder.register(on, off);
			events.push(on, off);
		}
		tracks.push(writeTrack(events, track.durationFrames === undefined ? undefined : tick(track.durationFrames), paddingBudget, noteOrder.observe));
	}
	return Uint8Array.from(writeMidi({
		header: { format: 1, numTracks: count, ticksPerBeat: division }, tracks,
	}, { running: false, maxBytes: MIDI_FILE_MAX_BYTES }));
}

function writtenAuxiliaryEvent(event: MidiFileEvent): boolean {
	return !(event.status === 255 && ([3, 47, 81, 88].includes(event.metaType!) || event.metaType === 0x54 && event.conductor === true));
}

/** Format 1 gives SMPTE offsets meaning only on its actual tempo-map track. */
function conductorSmpteOffsets(document: MidiFileDocument, separateConductor: boolean): readonly MidiFileEvent[] {
	let retained: MidiFileEvent | undefined;
	for (const [index, track] of document.tracks.entries()) for (const event of track.events ?? []) {
		if (event.status !== 255 || event.metaType !== 0x54) continue;
		if (event.conductor === undefined) throw new RangeError('MIDI SMPTE Offset has ambiguous conductor provenance. Reimport the original MIDI file.');
		if (!event.conductor) {
			if (!separateConductor && index === 0) throw new RangeError('MIDI export cannot activate an ignored SMPTE Offset on its tempo-map track.');
			continue;
		}
		if (event.frame !== 0) throw new RangeError('MIDI export cannot relocate an active SMPTE Offset from its original start.');
		if (retained && JSON.stringify(retained.data) !== JSON.stringify(event.data)) throw new RangeError('MIDI export has conflicting active SMPTE Offsets.');
		retained ??= event;
	}
	return retained ? [retained] : [];
}
