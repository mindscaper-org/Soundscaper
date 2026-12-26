/* SPDX-License-Identifier: AGPL-3.0-only */

import { createProjectStoreId } from '../common/editor/storage/project-store-defaults.ts';
import { sameProjectSnapshot } from '../common/editor/storage/project-snapshot-equality.ts';
import type { ProjectDocument } from '../common/editor/storage/project-repository.ts';
import type { ProjectRecoveryCandidate } from '../common/editor/storage/project-recovery-repository.ts';
import { ProjectCommittedMaintenanceError } from '../common/editor/storage/project-committed-maintenance-error.ts';
import { ProjectDuplicationIndeterminateError } from '../common/editor/storage/project-duplication.ts';
import { isCurrentProjectSchemaIdentity, SOUNDSCAPER_PROJECT_SCHEMA_FAMILY } from '../common/editor/project-schema-identity.ts';
import type { VideoTimingAssetReference } from '../common/editor/video-timing-asset-reference.ts';
import { cloneSoundscaperProject, validateSoundscaperProject } from './editor-project.ts';
import { repairSoundscaperProject, type SoundscaperProjectRepair } from './editor-project-recovery-repair.ts';
import { readSoundscaperRecoveryAvailableMediaSources, type SoundscaperRecoveryAudioSourceRepair } from './editor-project-recovery-media.ts';
import type { SoundscaperRecoveryVideoEvidence } from './editor-project-recovery-video.ts';
import {
	isSoundscaperRecoveryBlockedFailure,
	SoundscaperDesktopProjectLibraryCommittedError,
	SoundscaperDesktopProjectLibraryIndeterminateError,
} from './editor-project-recovery-evidence.ts';
import { soundscaperRecoveryTitle } from './editor-project-copy-title.ts';
import type {
	SoundscaperProjectRecoveryActions, SoundscaperProjectRecoveryInspection,
	SoundscaperProjectRecoveryResult, SoundscaperProjectRecoveryStore,
} from './editor-project-recovery-types.ts';

export type { SoundscaperProjectRecoveryInspection, SoundscaperProjectRecoveryResult,
	SoundscaperProjectRecoveryStore, SoundscaperProjectRecoveryActions } from './editor-project-recovery-types.ts';

interface InspectionAuthority {
	readonly store: SoundscaperProjectRecoveryStore;
	readonly rows: readonly ProjectRecoveryCandidate[];
	operation: Readonly<{ candidateIndex: number; result: Promise<SoundscaperProjectRecoveryResult> }> | null;
	publication: PendingPublication | null;
}
interface PendingPublication {
	readonly candidateIndex: number;
	readonly expected: ProjectDocument;
	readonly sourceRevision: number | null;
	readonly changes: SoundscaperProjectRepair['changes'];
}
const INSPECTIONS = new WeakMap<SoundscaperProjectRecoveryInspection, InspectionAuthority>();
const NO_RECOVERY_CHANGES: SoundscaperProjectRepair['changes'] = Object.freeze([]);
interface CandidateMedia {
	readonly available: ReadonlySet<string>;
	readonly verifiedVideoOriginals: ReadonlySet<string>;
	readonly managedVideoTimingRepairs: ReadonlyMap<string, Readonly<VideoTimingAssetReference>>;
	readonly audioSourceRepairs: ReadonlyMap<string, SoundscaperRecoveryAudioSourceRepair>;
}
interface PreparedSnapshot extends CandidateMedia {
	readonly project: unknown;
	readonly changes: SoundscaperProjectRepair['changes'];
}

/** Inspect every retained revision independently, even when ordinary project loading rejects the current row. */
export async function inspectSoundscaperProjectRecovery(
	store: SoundscaperProjectRecoveryStore, projectId: string,
): Promise<SoundscaperProjectRecoveryInspection> {
	const rows = await store.readProjectRecoveryCandidates(projectId);
	if (rows.length === 0) throw new Error('No saved project or retained revision is available for recovery.');
	const candidates = [];
	const availability = new Map<string, boolean>();
	const videoEvidence: SoundscaperRecoveryVideoEvidence = { timingReferences: new Map() };
	const preparedSnapshots = new Map<number, PreparedSnapshot>();
	let title: string | undefined;
	let timeout: Error | undefined;
	for (const row of rows) {
		try {
			const project = record(row.project);
			if (project?.id !== projectId) throw new Error('Saved project identity does not match its storage key.');
			if (title === undefined && isCurrentProjectSchemaIdentity(project, SOUNDSCAPER_PROJECT_SCHEMA_FAMILY)) {
				const savedTitle: unknown = Object.getOwnPropertyDescriptor(project, 'title')?.value;
				if (typeof savedTitle === 'string' && savedTitle.trim()) title = savedTitle;
			}
			const media = await readCandidateMedia(store, row, availability, videoEvidence);
			const previous = row.revision === null ? undefined : preparedSnapshots.get(row.revision);
			// Equal documents share a repair only when their independently observed media agree.
			const sameDocument = previous && sameProjectSnapshot(previous.project, row.project);
			const changes = sameDocument && sameAvailableMedia(previous.available, media.available)
				&& sameAvailableMedia(previous.verifiedVideoOriginals, media.verifiedVideoOriginals)
				? previous.changes : repairSoundscaperProject(row.project, media.available, media).changes;
			if (row.revision !== null && (!previous || sameDocument && changes !== previous.changes)) {
				preparedSnapshots.set(row.revision, { project: row.project, ...media, changes });
			}
			candidates.push(Object.freeze({ key: row.key, kind: row.kind, revision: row.revision,
				status: changes.length === 0 ? 'usable' as const : 'repairable' as const,
				changes, error: row.diagnostic ?? null }));
		} catch (error) {
			if (isSoundscaperRecoveryBlockedFailure(error)) throw error;
			const timedOut = error instanceof Error && error.name === 'TimeoutError';
			if (timedOut) timeout ??= error;
			candidates.push(Object.freeze({ key: row.key, kind: row.kind, revision: row.revision,
				status: timedOut ? 'unavailable' as const : 'unrecoverable' as const, changes: NO_RECOVERY_CHANGES, error: message(error) }));
		}
	}
	if (timeout && !candidates.some(({ status }) => status === 'usable' || status === 'repairable')) throw timeout;
	const inspection: SoundscaperProjectRecoveryInspection = Object.freeze({
		projectId, title: title ?? 'Damaged project', candidates: Object.freeze(candidates),
	});
	INSPECTIONS.set(inspection, { store, rows, operation: null, publication: null });
	return inspection;
}

/** Create a fresh library copy. The original document, revisions, and source bodies are never deleted or overwritten. */
export async function createSoundscaperProjectRecoveryCopy(
	store: SoundscaperProjectRecoveryStore, inspection: SoundscaperProjectRecoveryInspection, candidateIndex: number,
): Promise<SoundscaperProjectRecoveryResult> {
	const authority = INSPECTIONS.get(inspection);
	if (!authority || authority.store !== store) throw new Error('A current recovery inspection is required.');
	if (!Number.isSafeInteger(candidateIndex) || candidateIndex < 0) throw new Error('A recovery candidate is required.');
	const row = authority.rows[candidateIndex];
	const candidate = inspection.candidates[candidateIndex];
	if (!row || (candidate?.status !== 'usable' && candidate?.status !== 'repairable')) throw new Error('This recovery candidate cannot be restored.');
	if (authority.operation) {
		if (authority.operation.candidateIndex !== candidateIndex) throw new Error('A different recovery candidate is already being restored.');
		return authority.operation.result;
	}
	const result = Promise.resolve().then(() => publishRecoveryCopy(authority, inspection, candidateIndex, row, candidate.changes))
		.finally(() => { authority.operation = null; });
	authority.operation = { candidateIndex, result };
	return result;
}

async function publishRecoveryCopy(authority: InspectionAuthority, inspection: SoundscaperProjectRecoveryInspection,
	candidateIndex: number, row: ProjectRecoveryCandidate, proposedChanges: SoundscaperProjectRepair['changes'],
): Promise<SoundscaperProjectRecoveryResult> {
	const { store } = authority;
	const pending = authority.publication;
	if (pending) {
		if (pending.candidateIndex !== candidateIndex) throw new Error('A recovered copy publication is unresolved; retry the same recovery.');
		return complete(inspection, await verifyPublication(store, pending.expected), pending.sourceRevision, pending.changes);
	}
	const current = store.readProjectRecoveryCandidate
		? await store.readProjectRecoveryCandidate(inspection.projectId, row)
		: (await store.readProjectRecoveryCandidates(inspection.projectId)).find(({ key }) => key === row.key);
	if (!current || !sameProjectSnapshot(row, current)) throw new Error('The saved recovery candidate changed; inspect the project again.');
	const media = await readCandidateMedia(store, current);
	const repaired = repairSoundscaperProject(current.project, media.available, media);
	if (!sameProjectSnapshot(repaired.changes, proposedChanges)) throw new Error('The saved recovery candidate changed; inspect the project again.');
	const timestamp = new Date().toISOString();
	const copyProjectId = createProjectStoreId('project');
	const title = soundscaperRecoveryTitle(inspection.title);
	// Duplication copies the admitted repair and owns exact linked-original aliases and rollback.
	const created = await store.linkedOriginalStoreService.duplicateProject({
		loadProject: (projectId) => Promise.resolve(projectId === inspection.projectId ? repaired.project : null),
		listProjects: async () => {
			const summaries = await store.listProjectRecoverySummaries();
			return [{ id: inspection.projectId }, ...summaries.filter(({ id }) => id !== inspection.projectId).map(({ id }) => ({ id }))];
		},
		createProjectIfAbsent: async (copy) => {
			try {
				// A stale imported ADM fence may require nonzero independent history.
				// Desktop's ordinary fresh-project entry point accepts revision zero;
				// its exact archive publication already supports this saved revision.
				return await (copy.revision !== 0 && store.createScapeProjectIfAbsent
					? store.createScapeProjectIfAbsent(copy) : store.createProjectIfAbsent(copy));
			}
			catch (error) {
				if (error instanceof ProjectCommittedMaintenanceError && error.committedProject.id === copy.id) {
					validateSoundscaperProject(error.committedProject);
					return error.committedProject;
				}
				if (!(error instanceof SoundscaperDesktopProjectLibraryCommittedError
					|| error instanceof SoundscaperDesktopProjectLibraryIndeterminateError)
					|| error.operation !== 'publication' || error.projectId !== copy.id) throw error;
				authority.publication = { candidateIndex, expected: copy, sourceRevision: row.revision, changes: repaired.changes };
				// A main publication can outlive renderer reconciliation. Retain exact aliases
				// and the copy ID until its authoritative saved snapshot can be verified.
				try { return await verifyPublication(store, copy); }
				catch (verificationError) { throw new ProjectDuplicationIndeterminateError(copy.id, new AggregateError([error, verificationError])); }
			}
		},
	}, { sourceProjectId: inspection.projectId, copyProjectId, title, timestamp });
	return complete(inspection, created, row.revision, repaired.changes);
}

async function verifyPublication(store: SoundscaperProjectRecoveryStore, expected: ProjectDocument): Promise<ProjectDocument> {
	let project: unknown;
	if (store.readCurrentRecoveryProject) project = await store.readCurrentRecoveryProject(expected.id);
	else {
		const latest = (await store.readProjectRecoveryCandidates(expected.id)).find(({ kind }) => kind === 'current');
		project = latest?.diagnostic ? null : latest?.project;
	}
	if (!sameProjectSnapshot(project, expected)) {
		throw new Error('The recovered copy publication cannot yet be verified; retry the same recovery.');
	}
	validateSoundscaperProject(project);
	return project as ProjectDocument;
}
function complete(inspection: SoundscaperProjectRecoveryInspection, created: ProjectDocument, sourceRevision: number | null,
	changes: SoundscaperProjectRepair['changes']): SoundscaperProjectRecoveryResult {
	validateSoundscaperProject(created);
	INSPECTIONS.delete(inspection);
	return Object.freeze({ project: cloneSoundscaperProject(created), sourceRevision, changes });
}

export function createSoundscaperProjectRecoveryActions(store: SoundscaperProjectRecoveryStore): SoundscaperProjectRecoveryActions {
	return Object.freeze({
		list: async () => store.listProjectRecoverySummaries(),
		inspect: (projectId: string) => inspectSoundscaperProjectRecovery(store, projectId),
		recover: (inspection: SoundscaperProjectRecoveryInspection, index: number) => createSoundscaperProjectRecoveryCopy(store, inspection, index),
	});
}

async function readCandidateMedia(store: SoundscaperProjectRecoveryStore, row: ProjectRecoveryCandidate,
	availability?: Map<string, boolean>, videoEvidence: SoundscaperRecoveryVideoEvidence = { timingReferences: new Map() },
): Promise<CandidateMedia> {
	if (!isCurrentProjectSchemaIdentity(row.project, SOUNDSCAPER_PROJECT_SCHEMA_FAMILY)) {
		throw new Error('Recovery supports only the current Soundscaper project schema.');
	}
	const verifiedVideoOriginals = new Set<string>();
	const managedVideoTimingRepairs = new Map<string, Readonly<VideoTimingAssetReference>>();
	const audioSourceRepairs = new Map<string, SoundscaperRecoveryAudioSourceRepair>();
	const available = await readSoundscaperRecoveryAvailableMediaSources(store, row.project, availability, {
		video: { ...videoEvidence, verifiedOriginals: verifiedVideoOriginals, managedTimingRepairs: managedVideoTimingRepairs },
		audioSourceRepairs,
	});
	return { available, verifiedVideoOriginals, managedVideoTimingRepairs, audioSourceRepairs };
}
function sameAvailableMedia(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
	if (left.size !== right.size) return false;
	for (const id of left) if (!right.has(id)) return false;
	return true;
}
function record(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function message(error: unknown): string { return error instanceof Error ? error.message : String(error); }
