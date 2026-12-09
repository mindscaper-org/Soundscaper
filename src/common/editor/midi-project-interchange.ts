/* SPDX-License-Identifier: AGPL-3.0-only */
import { readMidiClip, readMidiTrack } from './midi-model.ts';
import { MIDI_FILE_MAX_EVENTS, validateMidiFileDocument, type MidiFileDocument, type MidiFileEvent, type MidiFileSignature } from './midi-file-types.ts';
import { midiProjectTiming } from './midi-project-timing.ts';
import { midiInitialTimingEvent } from './midi-initial-timing.ts';
import { midiClipOccurrences } from './midi-project-source-projection.ts';
import { quietMidiClipPerformanceEvents, type MidiPerformanceOccurrence } from './midi-project-performance-state.ts';
import { isMidiProgramStateEvent } from './midi-project-program-defaults.ts';
import { createMidiClipEventProjection } from './midi-project-event-projection.ts';
import { createMidiClipNoteProjection } from './midi-project-note-projection.ts';
import { assertMidiClipTailBoundaries, type MidiClipTailBoundary } from './midi-project-clip-tail-boundaries.ts';
import type { MidiSilentNoteOmission } from './midi-file-delivery-report.ts';

interface MidiExportProject extends Readonly<Record<string, unknown>> {
	readonly sampleRate: number;
	readonly tracks: readonly Readonly<Record<string, unknown>>[];
	readonly clips: readonly Readonly<Record<string, unknown>>[];
	readonly tempo?: Readonly<{ bpm?: number; timeSignature?: Readonly<{ numerator?: number; denominator?: number }> }>;
}

/** Export the audible placement of MIDI clips; trimmed portions stay in the project. */
export function midiDocumentFromProject(project: MidiExportProject,
	onSilentNotesOmitted?: (omission: MidiSilentNoteOmission) => void): MidiFileDocument {
	const timing = midiProjectTiming(project);
	const projectionProject = { sampleRate: project.sampleRate, tempoMap: timing.tempoMap };
	const tempos = new Map(timing.tempos.map(tempo => [tempo.frame, tempo]));
	const signatures = new Map(timing.signatures.map(signature => [signature.frame, signature]));
	let preservedRootSignature: MidiFileSignature | undefined;
	let eventCount = tempos.size + signatures.size;
	const reserveEvents = (count: number): void => {
		eventCount += count;
		if (eventCount > MIDI_FILE_MAX_EVENTS) throw new RangeError('MIDI export contains too many events.');
	};
	const addTiming = <Value extends Readonly<{ frame: number }>>(target: Map<number, Value>, values: readonly Value[]): void => {
		for (const value of values) {
			if (!target.has(value.frame)) reserveEvents(1);
			target.set(value.frame, value);
		}
	};
	const rawSources: readonly unknown[] = Array.isArray(project.sources) ? project.sources : [];
	const sourcesById = new Map(rawSources.filter(isRecord).map(source => [String(source.id), source]));
	const occurrences: MidiPerformanceOccurrence[] = [];
	let exportedTracks = 0;
	const clipsById = new Map(project.clips.map(clip => [String(clip.id), clip]));
	const boundaries: MidiClipTailBoundary[] = [];
	const tracks = project.tracks.flatMap(track => {
		const metadata = readMidiTrack(track);
		if (!metadata) return [];
		const trackIndex = exportedTracks++;
		const volumeDefault = metadata.instrument === 'fluidsynth' || metadata.instrument === 'libadlmidi' ? 100 : 127;
		const notes: MidiFileDocument['tracks'][number]['notes'][number][] = [];
		const events: MidiFileEvent[] = [];
		let durationFrames = 0;
		let omittedNotes = 0;
		for (const id of Array.isArray(track.clipIds) ? track.clipIds : []) {
			const persistedClip = clipsById.get(String(id));
			const data = readMidiClip(persistedClip);
			if (!persistedClip || !data) continue;
			const source = sourcesById.get(String(persistedClip.sourceId));
			const eventProjection = createMidiClipEventProjection(data.interchange, volumeDefault);
			// SMF encodes Note On at velocity zero as a release, so a silent
			// authoring note cannot enter its audible voice or pedal projection.
			const silent = onSilentNotesOmitted ? data.notes.filter(note => note.velocity === 0) : [];
			const noteProjection = createMidiClipNoteProjection(silent.length
				? { ...data, notes: data.notes.filter(note => note.velocity > 0) }
				: data);
			const importedRootTempo = data.interchange && midiInitialTimingEvent(data.interchange.tempos);
			const preserveTempos = !timing.hasTempoChanges && importedRootTempo && Math.abs(importedRootTempo.bpm - timing.tempos[0]!.bpm) < 0.000001;
			const importedRootSignature = data.interchange && midiInitialTimingEvent(data.interchange.signatures);
			const preserveSignatures = !timing.hasSignatureChanges && importedRootSignature && importedRootSignature.numerator === timing.signatures[0]!.numerator
				&& importedRootSignature.denominator === timing.signatures[0]!.denominator;
			if (preserveSignatures && !preservedRootSignature) preservedRootSignature = importedRootSignature;
			let occurrence = 0;
			const firstNote = notes.length;
			let clipEnd = 0;
			for (const { start, sourceFrames, timelineStart, timelineEnd, global, initializePerformance } of midiClipOccurrences(projectionProject, persistedClip)) {
				durationFrames = Math.max(durationFrames, timelineEnd);
				clipEnd = Math.max(clipEnd, timelineEnd);
				const prefix = `${String(persistedClip.id)}${occurrence ? `:loop-${occurrence}` : ''}`;
				occurrence += 1;
				for (const note of silent) {
					const noteEnd = note.onsetStop ? note.startFrame + 1 : note.startFrame + note.durationFrames;
					if (note.startFrame < start + sourceFrames && noteEnd > start) omittedNotes += 1;
				}
				const firstOccurrenceNote = notes.length;
				for (const note of noteProjection(start, sourceFrames, global)) {
					reserveEvents(1);
					const onsetStop = note.onsetStop?.kind === 'all-notes-off'
						? { ...note.onsetStop, releaseId: `${prefix}:${note.onsetStop.releaseId}` } : note.onsetStop;
					notes.push({ ...note, id: `${prefix}:${note.id}`, ...(onsetStop ? { onsetStop } : {}) });
				}
				const visible = eventProjection.events(start, sourceFrames, timelineStart, global, initializePerformance);
				occurrences.push({ track: trackIndex, start: timelineStart, end: timelineEnd, notes: notes.slice(firstOccurrenceNote), events: visible,
					volumeDefault,
					eligible: Boolean(source && source.sampleRate === project.sampleRate && start === 0 && sourceFrames === source.frameCount
						&& timelineEnd - timelineStart === sourceFrames && initializePerformance !== true && persistedClip.reversed !== true && persistedClip.warpMap == null) });
				reserveEvents(visible.length);
				for (const event of visible) events.push(event.releaseId === undefined ? event : { ...event, releaseId: `${prefix}:${event.releaseId}` });
				if (preserveTempos) {
					const visible = eventProjection.tempos(start, sourceFrames, timelineStart, global, initializePerformance);
					addTiming(tempos, visible);
				}
				if (preserveSignatures) {
					const visible = eventProjection.signatures(start, sourceFrames, timelineStart, global, initializePerformance);
					addTiming(signatures, visible);
				}
			}
			if (notes.length > firstNote) boundaries.push({ notes: notes.slice(firstNote), events, endFrame: clipEnd });
		}
		const name = String(track.name);
		if (omittedNotes > 0) onSilentNotesOmitted?.({ name, noteCount: omittedNotes });
		return [{ name, notes, events, durationFrames, ...(metadata.channel === undefined ? {} : { channel: metadata.channel }), ...(metadata.program === undefined ? {} : { program: metadata.program }) }];
	});
	if (!tracks.length) throw new RangeError('The project has no MIDI tracks to export.');
	tempos.set(0, timing.tempos[0]!);
	signatures.set(0, { ...preservedRootSignature, ...timing.signatures[0]! });
	const document = { sampleRate: project.sampleRate, tracks, tempos: [...tempos.values()].sort(byFrame), signatures: [...signatures.values()].sort(byFrame) };
	validateMidiFileDocument(document);
	assertMidiClipTailBoundaries(document, boundaries);
	for (const [index, additions] of quietMidiClipPerformanceEvents(document, occurrences, reserveEvents)) {
		const events = tracks[index]!.events;
		// Establish source defaults before its own bank/program setup at the same onset.
		const setup = additions.filter(isMidiProgramStateEvent);
		if (tracks[index]!.program !== undefined && !events.some(event => (event.status & 240) === 192) && setup.some(event => (event.status & 240) === 192)) {
			reserveEvents(1); setup.unshift({ frame: 0, status: 192 | (tracks[index]!.channel ?? 0), data: [tracks[index]!.program!] });
		}
		tracks[index]!.events = [...setup, ...events, ...additions.filter(event => !isMidiProgramStateEvent(event))].sort(byFrame);
	}
	return document;
}

function byFrame(a: Readonly<{ frame: number }>, b: Readonly<{ frame: number }>): number { return a.frame - b.frame; }

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}
