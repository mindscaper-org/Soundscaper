/* SPDX-License-Identifier: AGPL-3.0-only */

import { TRANSCRIPT_EDITING_COPY_BY_LOCALE } from '../../../../i18n/editor-transcript-editing-copy.ts';
import { setLocalizedStatus } from '../../../../i18n/presentation-message.ts';
import { readTranscriptSourceBodies, visibleTranscriptReferences } from '../../../assistance/transcript-source-bodies.ts';
import { prepareDisjointRangeDeleteCommand } from '../../../commands/range-runtime.js';
import { createEditorCommandMutationTransaction } from '../../../commands/mutation-transaction.ts';
import { projectForCommandConsumers } from '../../../project-current-runtime.ts';
import { prepareFrozenTrackEditCommand } from '../../shared/frozen-track-edit-command.ts';
import { selectAudioEditorControllerEditBlock } from '../../../edit-blocking.ts';
import { projectTranscriptContents, transcriptEditingProject, transcriptTextSelection,
	transcriptEditingGeometryKey } from '../../../transcript-editing.ts';
import type { AudioEditorCommand } from '../../../commands/protocol.ts';
import type { TranscriptEditingDependencies, TranscriptEditingDocument } from '../transcript-editing-actions.ts';
import { prepareTranscriptSpeakerSplit } from './transcript-speaker-split.ts';

export function createTranscriptEditingActions(dependencies: TranscriptEditingDependencies) {
	function current(projectId: string, revision?: number) {
		const project = transcriptEditingProject(dependencies.getProject());
		if (project.id !== projectId || revision !== undefined && project.revision !== revision) {
			throw new Error('The transcript no longer matches the current project.');
		}
		return project;
	}

	async function read(projectId: string): Promise<TranscriptEditingDocument> {
		const { project, bodies, revision } = await loadTranscriptBodies(projectId);
		return { projectId, revision, ...projectTranscriptContents(project, bodies, dependencies.state.missingSourceIds) };
	}

	async function loadTranscriptBodies(projectId: string, sourceIds?: ReadonlySet<unknown>) {
		const authored = dependencies.getProject();
		const project = transcriptEditingProject(authored);
		if (project.id !== projectId) throw new Error('The transcript no longer matches the current project.');
		const geometry = transcriptEditingGeometryKey(authored);
		const assertGeometry = () => {
			const latest = dependencies.getProject() as { readonly id?: unknown; readonly revision?: unknown } | null;
			if (latest?.id !== projectId || !Number.isSafeInteger(latest.revision)) {
				throw new Error('The transcript no longer matches the current project.');
			}
			if (transcriptEditingGeometryKey(latest) !== geometry) throw new Error('The transcript audio changed while it was loading.');
			return Number(latest.revision);
		};
		const references = visibleTranscriptReferences(project, sourceIds);
		const bodies = await readTranscriptSourceBodies(references, dependencies.store, assertGeometry);
		return { project, bodies, revision: assertGeometry() };
	}

	async function remove(projectId: string, revision: number, wordIds: readonly string[]): Promise<void> {
		current(projectId, revision);
		const document = await read(projectId);
		const project = current(projectId, revision);
		if (selectAudioEditorControllerEditBlock(dependencies.state).blocked) {
			throw new Error('Transcript editing is unavailable while the project is busy or read-only.');
		}
		const ids = new Set(wordIds), selected = document.words.filter(word => ids.has(word.id));
		if (!selected.length || selected.length !== ids.size || selected.some(word => word.locked)) {
			throw new Error('The transcript selection is unavailable or locked.');
		}
		const selection = transcriptTextSelection(selected)!;
		const working = structuredClone(projectForCommandConsumers(project));
		const transaction = createEditorCommandMutationTransaction(project, working);
		const commands: AudioEditorCommand[] = [];
		const byTrack = new Map<string, Map<string, typeof selected>>();
		for (const word of selected) {
			let passages = byTrack.get(word.trackId);
			if (!passages) byTrack.set(word.trackId, passages = new Map());
			const group = passages.get(word.clipId);
			if (group) group.push(word);
			else passages.set(word.clipId, [word]);
		}
		for (const [trackId, passages] of byTrack) {
			const ranges = Array.from(passages.values(), words => transcriptTextSelection(words)!);
			const command = prepareDisjointRangeDeleteCommand(working, { ranges,
				trackIds: [trackId], rippleMode: 'track' }) as AudioEditorCommand;
			transaction.mutate(working, command);
			commands.push(command);
		}
		current(projectId, revision);
		dependencies.commit(prepareFrozenTrackEditCommand(dependencies.getProject(), { type: 'batch', commands: [...commands, { type: 'selection/set',
			startFrame: selection.startFrame, endFrame: selection.startFrame, trackIds: selection.trackIds,
			clipIds: [], frequencyRange: null }] }));
	}

	async function splitBySpeaker(projectId: string, revision: number, trackId: string, clipId?: string): Promise<number> {
		const project = current(projectId, revision);
		assertSpeakerSplitAvailable();
		const track = project.tracks.find(track => track.id === trackId);
		if (track?.type !== 'audio' || track.locked === true || !Array.isArray(track.clipIds)) {
			throw new Error('The selected audio track is unavailable or locked.');
		}
		const clipIds = new Set<unknown>(clipId === undefined ? track.clipIds : track.clipIds.filter(id => id === clipId));
		const clips = project.clips.filter(clip => clip.kind === 'audio' && clipIds.has(clip.id)
			&& typeof clip.sourceId === 'string' && !dependencies.state.missingSourceIds?.has(clip.sourceId));
		const { bodies } = await loadTranscriptBodies(projectId, new Set(clips.map(clip => clip.sourceId)));
		current(projectId, revision);
		assertSpeakerSplitAvailable();
		const availableClips = clips.filter(clip => !dependencies.state.missingSourceIds?.has(String(clip.sourceId)));
		const split = prepareTranscriptSpeakerSplit(project, track, availableClips, bodies);
		if (split) await dependencies.commit(split.command);
		if (dependencies.setStatus) {
			const key = split ? 'speakerSplitReady' : 'speakerSplitEmpty';
			setLocalizedStatus(dependencies.setStatus, dependencies.copy ?? {}, `ui.transcriptEditing.${key}`,
				undefined, 'info', { fallback: TRANSCRIPT_EDITING_COPY_BY_LOCALE.en[key] });
		}
		return split?.count ?? 0;
	}

	function assertSpeakerSplitAvailable(): void {
		if (selectAudioEditorControllerEditBlock(dependencies.state).blocked) {
			throw new Error('Splitting by speaker is unavailable while the project is busy or read-only.');
		}
	}
	return Object.freeze({ read, remove, splitBySpeaker });
}
