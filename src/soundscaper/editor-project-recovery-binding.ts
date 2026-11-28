/* SPDX-License-Identifier: AGPL-3.0-only */

import { createSoundscaperProjectRecoveryActions } from './editor-project-recovery-service.ts';
import { copyOrdinaryRecordingRecoveryToProject, type RecordingRecoveryJournalCopyPort } from '../common/editor/storage/recording-recovery-journal-copy.ts';
import type { SoundscaperProjectRecoveryInspection, SoundscaperProjectRecoveryResult, SoundscaperProjectRecoveryStore } from './editor-project-recovery-types.ts';
import { EditorProjectChangedError, type EditorProjectToken } from '../common/editor/controller/shared/lifecycle.ts';

interface RecoveryWorkspace {
	readonly project: { readonly id: string } | null;
	captureProjectGeneration(projectId?: string): EditorProjectToken;
	assertProjectGeneration(token: EditorProjectToken): void;
}

/** Open the published copy through the ordinary activation fences; retries reuse a completed publication. */
export function bindSoundscaperProjectRecovery(
	store: SoundscaperProjectRecoveryStore & { readonly analysisRepository?: RecordingRecoveryJournalCopyPort },
	open: (project: SoundscaperProjectRecoveryResult['project']) => PromiseLike<unknown> | unknown,
	workspace?: RecoveryWorkspace,
) {
	const service = createSoundscaperProjectRecoveryActions(store);
	const published = new WeakMap<SoundscaperProjectRecoveryInspection, Map<number, SoundscaperProjectRecoveryResult>>();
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
				let result = candidates.get(index);
				if (!result) { result = await service.recover(inspection, index); candidates.set(index, result); }
				assertCurrent();
				if (store.analysisRepository) await copyOrdinaryRecordingRecoveryToProject(store.analysisRepository, inspection.projectId, result.project);
				assertCurrent();
				await open(result.project);
				return result;
			}).finally(() => { inFlight.delete(inspection); });
			inFlight.set(inspection, { index, operation });
			return operation;
		},
	});
}
