/* SPDX-License-Identifier: AGPL-3.0-only */
import type { MidiClipData, MidiInstrument, MidiNote, MidiPreviewTarget } from '../../midi-model.ts';
import type { MidiExportChannels } from '../../midi-export-channels.ts';
import type { MidiFileDocument } from '../../midi-file-types.ts';
import type { ProjectChangedOptions } from '../document/project-mutation-service.ts';
import type { AudioEditorCommand } from '../../commands/protocol.ts';
import type { DeliveryReport } from '../../delivery-report.ts';

export interface MidiProject extends Readonly<Record<string, unknown>> {
	readonly id: string;
	readonly revision: number;
	readonly title: string;
	readonly sampleRate: number;
	readonly tracks: readonly Readonly<Record<string, unknown>>[];
	readonly clips: readonly Readonly<Record<string, unknown>>[];
	readonly sources?: readonly Readonly<Record<string, unknown>>[];
	readonly tempo?: Readonly<{ bpm?: number; timeSignature?: Readonly<{ numerator?: number; denominator?: number }> }>;
}
export interface MidiSourceWriter {
	write(channels: Float32Array[]): Promise<unknown> | unknown;
	commit(metadata?: Readonly<Record<string, unknown>>): Promise<unknown> | unknown;
	abort(reason?: unknown): Promise<unknown> | unknown;
}
export interface MidiServiceDependencies {
	getProject(): MidiProject | null;
	editingBlocked(): boolean;
	commit(command: AudioEditorCommand, selection?: MidiTransferSelection, options?: ProjectChangedOptions): unknown;
	createId(prefix: string): string;
	readonly trackName: () => string;
	readonly clipName: () => string;
	readonly store: Readonly<{
		writeMidiSource?(id: string, recipe: Readonly<{ data: MidiClipData; instrument: MidiInstrument; sampleRate: number }>, metadata: Readonly<Record<string, unknown>>): Promise<Readonly<Record<string, unknown>>>;
		beginSourceWrite(id: string, metadata: Readonly<Record<string, unknown>>): Promise<MidiSourceWriter>;
		deleteSource(id: string): Promise<unknown>;
	}>;
	previewNote(pitch: number, instrument: MidiInstrument, signal?: AbortSignal, data?: MidiClipData): Promise<void>;
	saveFile(request: Readonly<Record<string, unknown>>): Promise<unknown> | unknown;
	publishDeliveryReport?(report: DeliveryReport): void;
}
export interface MidiCreatedTrack { readonly trackId: string; readonly clipId: string }
export interface MidiImportedClip { readonly trackId: string | null; readonly clipId: string }
export interface MidiNoteUpdate { readonly id: string; readonly changes: Partial<MidiNote> }
export interface MidiClipResize {
	readonly timelineStartFrame: number;
	readonly sourceStartFrame: number;
	readonly durationFrames: number;
}
export interface MidiTransferSnapshot {
	readonly clips: readonly Readonly<{ id: string; sourceId?: unknown; sourceDurationFrames?: unknown; opaqueExtensions?: unknown }>[];
	readonly tracks: readonly Readonly<{ clipIds?: readonly string[]; opaqueExtensions?: unknown }>[];
	readonly sources?: readonly Readonly<{ id: string; kind?: unknown; sampleRate?: unknown; frameCount?: unknown }>[];
}
export interface MidiTransferSelection { readonly selectTrackId?: string | null; readonly selectClipId?: string | null }
export interface MidiService {
	/** Advance pending work only across an authoritative selection-only update. */
	followSelection(before: MidiProject, after: MidiProject): void;
	/** Wait for MIDI work requested before this barrier, including source publication. */
	settled(expectedProject?: MidiProject, readiness?: PromiseLike<unknown>): Promise<void>;
	hasPendingEdits(): boolean;
	commitTransfer(command: AudioEditorCommand, preview: (command: AudioEditorCommand) => MidiTransferSnapshot, selection?: MidiTransferSelection, options?: ProjectChangedOptions): Promise<unknown>;
	addTrack(): Promise<MidiCreatedTrack>;
	addNote(clipId: string, note: MidiNote): Promise<void>;
	updateNote(clipId: string, noteId: string, changes: Partial<MidiNote>): Promise<void>;
	updateNotes(clipId: string, updates: readonly MidiNoteUpdate[]): Promise<void>;
	deleteNotes(clipId: string, noteIds: readonly string[]): Promise<void>;
	resizeClip(clipId: string, changes: MidiClipResize): Promise<void>;
	setInstrument(trackId: string, instrument: MidiInstrument): Promise<void>;
	previewNote(pitch: number, instrument?: MidiInstrument, signal?: AbortSignal, target?: MidiPreviewTarget): Promise<void>;
	importDocument(document: MidiFileDocument, options?: Readonly<{ timelineStartFrame?: number; destination?: 'timeline' | 'project-bin'; signal?: AbortSignal }>): Promise<readonly MidiImportedClip[]>;
	exportFile(format: 'midi' | 'allegro', isOriginCurrent?: () => boolean, channels?: MidiExportChannels): Promise<unknown>;
}
