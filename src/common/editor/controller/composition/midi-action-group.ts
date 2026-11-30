/* SPDX-License-Identifier: AGPL-3.0-only */
import type { ProjectChangedOptions } from '../document/project-mutation-service.ts';
import type { EditorActionRuntime } from './action-facade-runtime.ts';
import type { AudioEditorCommand } from '../../commands/protocol.ts';
import type { MidiExportChannels } from '../../midi-export-channels.ts';
import { midiScoreChannels } from '../../midi-track-channels.ts';
import type { EngineMidiNotePreview } from '../../engine/public-api.ts';
import { readMidiClip, readMidiTrack } from '../../midi-model.ts';
import type { MidiTransferSelection, MidiTransferSnapshot } from '../track-audio/midi-service-types.ts';
import type { MidiProject, MidiService } from '../track-audio/midi-service-types.ts';
import type { MidiInstrument, MidiNote, MidiPreviewTarget } from '../../midi-model.ts';
import type { MidiClipResize, MidiNoteUpdate } from '../track-audio/midi-service-types.ts';
import { createMidiImportFiles } from './internal/midi-import-files.ts';
import { resolveMidiCopy } from '../../../i18n/editor-midi-copy.ts';
import { EditorProjectChangedError, isCurrentAssertion } from '../shared/lifecycle.ts';
import { raceAbortableRead } from '../../../foundation/abort-race.ts';

/** Keep the beta synthesizer and file codecs outside the initial editor graph. */
export function createMidiActionGroup(scope: EditorActionRuntime) {
	let loaded: Promise<Readonly<MidiService>> | null = null;
	let owner: Readonly<MidiService> | null = null;
	const pendingCalls = new Set<Promise<unknown>>();
	const awaitingService = new Set<{ project: MidiProject | null }>();
	const service = () => loaded ??= import('../track-audio/midi-service.ts').then(({ createMidiService }) => owner = createMidiService({
		getProject: scope.getProject,
		editingBlocked: () => Boolean(scope.state.phase === 'disposed' || scope.state.phase === 'disposing' || scope.state.readOnly || scope.state.projectActivationPending || scope.state.recorder || scope.state.recordingStarting || scope.state.projectAdministrationPending),
		commit: scope.commit,
		createId: scope.createStableId,
		trackName: () => resolveMidiCopy(scope.copy).track,
		clipName: () => resolveMidiCopy(scope.copy).clip,
		store: scope.store,
		previewNote: async (pitch, instrument, signal, data) => {
			const { previewMidiNote } = await import('../track-audio/midi-preview.ts');
			await previewMidiNote(scope.engine, pitch, instrument, signal, undefined, data);
		},
		saveFile: request => scope.fileService.saveFile(request),
		publishDeliveryReport: report => {
			if (scope.state.phase === 'disposed' || scope.state.phase === 'disposing') return;
			scope.state.deliveryReport = report;
			scope.publishDocumentSnapshot();
		},
	}));
	function edit<Result>(action: (service: Readonly<MidiService>) => Promise<Result>): Promise<Result> {
		const context = { project: scope.getProject() };
		if (!owner) awaitingService.add(context);
		const operation = owner ? action(owner) : service().then(loaded => {
			if (scope.getProject() !== context.project) throw new EditorProjectChangedError();
			return action(loaded);
		}).finally(() => { awaitingService.delete(context); });
		pendingCalls.add(operation);
		void operation.then(() => { pendingCalls.delete(operation); }, () => { pendingCalls.delete(operation); });
		return operation;
	}
	const actions = Object.freeze({
		importDocument: (...args: Parameters<MidiService['importDocument']>) => edit(service => service.importDocument(...args)),
		addTrack: () => edit(service => service.addTrack()),
		addNote: (clipId: string, note: MidiNote) => edit(service => service.addNote(clipId, note)),
		updateNote: (clipId: string, id: string, changes: Partial<MidiNote>) => edit(service => service.updateNote(clipId, id, changes)),
		updateNotes: (clipId: string, updates: readonly MidiNoteUpdate[]) => edit(service => service.updateNotes(clipId, updates)),
		deleteNotes: (clipId: string, ids: readonly string[]) => edit(service => service.deleteNotes(clipId, ids)),
		resizeClip: (clipId: string, changes: MidiClipResize) => edit(service => service.resizeClip(clipId, changes)),
		setInstrument: (trackId: string, instrument: MidiInstrument) => edit(service => service.setInstrument(trackId, instrument)),
		prepareNotePreview: (instrument: MidiInstrument) => (scope.engine as Partial<EngineMidiNotePreview>).prepareMidiNotePreview?.(instrument),
		previewNote: async (pitch: number, instrument?: MidiInstrument, target?: MidiPreviewTarget) => {
			const task = scope.startMidiPreviewTask();
			try {
				const loaded = await raceAbortableRead(service, task.signal);
				task.assertCurrent();
				await loaded.previewNote(pitch, instrument, task.signal, target);
			} catch (error) { if (!task.signal.aborted) throw error; }
			finally { task.finish(); }
		},
		exportFile: async (format: 'midi' | 'allegro', channels?: MidiExportChannels) => {
			const id = scope.getProject()?.id;
			const token = id ? scope.captureProjectGeneration?.() : undefined;
			const isOriginCurrent = () => scope.getProject()?.id === id
				&& (!token || isCurrentAssertion(() => scope.assertProjectGeneration?.(token)));
			const loaded = await service();
			if (!isOriginCurrent()) throw new EditorProjectChangedError();
			return loaded.exportFile(format, isOriginCurrent, channels);
		},
	});
	const commitTransfer = (command: AudioEditorCommand, preview: (command: AudioEditorCommand) => MidiTransferSnapshot,
		selection?: MidiTransferSelection, options?: ProjectChangedOptions): unknown => {
		const project = scope.getProject();
		const containsMidi = Boolean(project?.clips.some(clip => readMidiClip(clip)))
			|| Boolean(project?.projectBin?.clips.some(clip => readMidiClip(clip)));
		const incomingMidi = (value: AudioEditorCommand): boolean => value.type === 'batch' ? value.commands.some(incomingMidi)
			: value.type === 'clip/add' ? Boolean(readMidiClip(value.clip))
				: value.type === 'clipboard/paste' ? value.clipboard.tracks.some(track => track.clips.some(clip => Boolean(readMidiClip(clip)))) : false;
		if (!containsMidi && !incomingMidi(command)) return scope.commit(command, selection, options);
		const transfers = (value: AudioEditorCommand): boolean => value.type === 'batch' ? value.commands.some(transfers)
			: ['clip/move', 'clip/transform-many', 'clip/add', 'clipboard/paste', 'project-bin/place'].includes(value.type);
		if (!transfers(command)) return scope.commit(command, selection, options);
		const after = preview(command);
		const beforeClips = new Map(project?.clips.map(clip => [clip.id, clip]));
		const reusable = new Map<unknown, Set<string>>();
		for (const track of project?.tracks ?? []) {
			const instrument = readMidiTrack(track)?.instrument;
			if (!instrument) continue;
			for (const id of track.clipIds ?? []) {
				const sourceId = beforeClips.get(id)?.sourceId;
				if (!sourceId) continue;
				const instruments = reusable.get(sourceId) ?? new Set<string>();
				instruments.add(JSON.stringify(instrument)); reusable.set(sourceId, instruments);
			}
		}
		const clips = new Map(after.clips.map(clip => [clip.id, clip]));
		const changedOwner = after.tracks.some(track => {
			const owner = readMidiTrack(track);
			return owner && track.clipIds?.some(id => {
				const clip = clips.get(id);
				const data = readMidiClip(clip);
				return clip && data && (!reusable.get(clip.sourceId)?.has(JSON.stringify(owner.instrument))
					|| owner.channel !== undefined && midiScoreChannels(data.notes, data.interchange?.events).some(channel => channel !== owner.channel));
			});
		});
		if (!changedOwner && !hasPendingEdits()) return scope.commit(command, selection, options);
		return edit(service => service.commitTransfer(command, preview, selection, options));
	};
	function hasPendingEdits(): boolean { return pendingCalls.size > 0 || Boolean(owner?.hasPendingEdits()); }
	const importer = createMidiImportFiles(scope, service);
	function followSelection(before: MidiProject, after: MidiProject): void {
		for (const context of awaitingService) if (context.project === before) context.project = after;
		owner?.followSelection(before, after);
		importer.followSelection(before, after);
	}
	return Object.freeze({ commitTransfer, hasPendingEdits, followSelection, importDocument: actions.importDocument, settled: async (expectedProject?: MidiProject, readiness?: PromiseLike<unknown>) => {
		if (!expectedProject) {
			await Promise.allSettled([...pendingCalls]);
			if (loaded) await (await loaded).settled();
			return;
		}
		const context = { project: expectedProject }; awaitingService.add(context);
		try {
			const fenced = owner ? owner.settled(context.project, readiness) : service().then(service => service.settled(context.project, readiness));
			void fenced.catch(() => undefined);
			await Promise.all([Promise.allSettled([...pendingCalls]), fenced]);
		} finally { awaitingService.delete(context); }
	}, actions, importFiles: importer.importFiles });
}
