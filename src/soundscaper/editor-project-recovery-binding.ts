/* SPDX-License-Identifier: AGPL-3.0-only */

import { createSoundscaperProjectRecoveryActions } from './editor-project-recovery-service.ts';
import { copyOrdinaryRecordingRecoveryToProject, type RecordingRecoveryJournalCopyPort } from '../common/editor/storage/recording-recovery-journal-copy.ts';
import { sameProjectSnapshot } from '../common/editor/storage/project-snapshot-equality.ts';
import type { SoundscaperProjectRecoveryInspection, SoundscaperProjectRecoveryResult, SoundscaperProjectRecoveryStore } from './editor-project-recovery-types.ts';
import { hasSoundscaperProjectRecoveryEvidence, isSoundscaperRecoveryBlockedFailure } from './editor-project-recovery-evidence.ts';
import { readSoundscaperRecoveryAvailableMediaSources } from './editor-project-recovery-media.ts';
import { validateSoundscaperProject } from './editor-project-validation.ts';
import { EditorProjectChangedError, type EditorProjectToken } from '../common/editor/controller/shared/lifecycle.ts';

interface RecoveryWorkspace {
	readonly project: { readonly id: string } | null;
	captureProjectGeneration(projectId?: string): EditorProjectToken;
	assertProjectGeneration(token: EditorProjectToken): void;
}

interface PublishedRecovery {
	readonly result: SoundscaperProjectRecoveryResult;
	checkpointsCopied: boolean;
}

interface RecoveryBindingStore extends SoundscaperProjectRecoveryStore {
	readonly analysisRepository?: RecordingRecoveryJournalCopyPort;
	loadProject(projectId: string): PromiseLike<unknown>;
}

/** Open the published copy through the ordinary activation fences; retries reuse a completed publication. */
export function bindSoundscaperProjectRecovery(
	store: RecoveryBindingStore,
	open: (project: SoundscaperProjectRecoveryResult['project']) => PromiseLike<unknown> | unknown,
	workspace?: RecoveryWorkspace,
) {
	const service = createSoundscaperProjectRecoveryActions(store);
	const published = new WeakMap<SoundscaperProjectRecoveryInspection, Map<number, PublishedRecovery>>();
	const inFlight = new WeakMap<SoundscaperProjectRecoveryInspection, { readonly index: number; readonly operation: Promise<SoundscaperProjectRecoveryResult> }>();
	return Object.freeze({
		list: service.list,
		inspect: service.inspect,
		recover(inspection: SoundscaperProjectRecoveryInspection, index: number): Promise<SoundscaperProjectRecoveryResult> {
			const pending = inFlight.get(inspection);
			if (pending) return pending.index === index ? pending.operation
				: Promise.reject(new Error('A different recovery candidate is already being restored.'));
			const token = workspace?.project ? workspace.captureProjectGeneration(workspace.project.id) : null;
			const assertCurrent = (): void => {
				if (token) workspace?.assertProjectGeneration(token);
				else if (workspace?.project) throw new EditorProjectChangedError();
			};
			const operation = Promise.resolve().then(async () => {
				let candidates = published.get(inspection);
				if (!candidates) { candidates = new Map(); published.set(inspection, candidates); }
				let recovery = candidates.get(index);
				const retrying = recovery !== undefined;
				if (!recovery) {
					recovery = { result: await service.recover(inspection, index), checkpointsCopied: false };
					candidates.set(index, recovery);
				}
				assertCurrent();
				const checkpointStore = !recovery.checkpointsCopied && store.analysisRepository;
				if (checkpointStore) {
					if (retrying) {
						await assertSavedRecoveryCopy(store, recovery.result.project);
						assertCurrent();
					}
					await copyOrdinaryRecordingRecoveryToProject(checkpointStore, inspection.projectId, recovery.result.project);
					recovery.checkpointsCopied = true;
				}
				if (retrying || checkpointStore) await assertSavedRecoveryCopy(store, recovery.result.project);
				assertCurrent();
				await open(recovery.result.project);
				return recovery.result;
			}).finally(() => { inFlight.delete(inspection); });
			inFlight.set(inspection, { index, operation });
			return operation;
		},
	});
}

async function assertSavedRecoveryCopy(store: RecoveryBindingStore, project: SoundscaperProjectRecoveryResult['project']): Promise<void> {
	if (!sameProjectSnapshot(await store.loadProject(project.id), project)) {
		throw new Error('The saved recovered copy has changed or is no longer available.');
	}
}

/** Saved document or media damage can enter repair; an unrelated open failure stays fatal. */
export async function hasSoundscaperProjectOpenRecovery(
	store: Pick<SoundscaperProjectRecoveryStore, 'readProjectRecoveryCandidates'> & Partial<Pick<SoundscaperProjectRecoveryStore, 'readSourceChunks' | 'getSourceMetadata' | 'loadMediaAsset' | 'resolveLinkedVideoOriginal' | 'getLinkedOriginalBinding'>>,
	projectId: string,
	error: unknown,
): Promise<boolean> {
	if (isSoundscaperRecoveryBlockedFailure(error)) return false;
	const rows = await store.readProjectRecoveryCandidates(projectId);
	if (hasSoundscaperProjectRecoveryEvidence(rows, error)) return true;
	const current = rows.find((row) => row.kind === 'current');
	if (!current || !store.readSourceChunks || !store.getSourceMetadata) return false;
	const project = current.project;
	if (!validateSoundscaperProject(project)) return false;
	const available = await readSoundscaperRecoveryAvailableMediaSources({ readSourceChunks: store.readSourceChunks.bind(store),
		getSourceMetadata: store.getSourceMetadata.bind(store),
		loadMediaAsset: store.loadMediaAsset?.bind(store), resolveLinkedVideoOriginal: store.resolveLinkedVideoOriginal?.bind(store),
		getLinkedOriginalBinding: store.getLinkedOriginalBinding?.bind(store) }, project);
	return project.sources.some((source) => (source.kind === 'audio' || source.kind === 'video') && !available.has(source.id));
}
