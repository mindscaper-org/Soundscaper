/* SPDX-License-Identifier: AGPL-3.0-only */

import type { ProjectRecoveryCandidate } from '../common/editor/storage/project-recovery-repository.ts';
import { validateSoundscaperProject, type SoundscaperProject } from './editor-project-validation.ts';
import { isProjectOpenRecoveryBlocked as isSoundscaperRecoveryBlockedFailure } from '../common/editor/controller/document/project-open-recovery.ts';
export { isSoundscaperRecoveryBlockedFailure };

const NATIVE_REVISION_MISMATCH = 'Soundscaper desktop baseline current project revision is missing or inconsistent';
const NATIVE_IMMUTABLE_FILE_MISSING = 'Soundscaper desktop baseline immutable file is missing';
const BUNDLE_IPC_ERROR = "Error invoking remote method 'soundscaper:v1:project-library:projects:bundle': Error: ";
const BODY_IPC_ERROR = "Error invoking remote method 'soundscaper:v1:project-library:bodies:read': Error: ";

/** Report confirmed damage or return the admitted current document for media inspection. */
export function readSoundscaperProjectRecoveryEvidence(
	rows: readonly ProjectRecoveryCandidate[], error: unknown,
): true | SoundscaperProject | null {
	if (!rows.length || isSoundscaperRecoveryBlockedFailure(error)) return null;
	if (error instanceof Error && (error.name === 'MissingStartupProjectError' || error.name === 'MissingProjectError'
		|| error.message === NATIVE_REVISION_MISMATCH || error.message === BUNDLE_IPC_ERROR + NATIVE_REVISION_MISMATCH
		|| error.message === NATIVE_IMMUTABLE_FILE_MISSING || error.message === BUNDLE_IPC_ERROR + NATIVE_IMMUTABLE_FILE_MISSING
		|| error.message === BODY_IPC_ERROR + NATIVE_IMMUTABLE_FILE_MISSING
		|| /Soundscaper desktop baseline immutable file (?:byte length changed|ended during verification|failed SHA-256 snapshot verification)/u.test(error.message))) return true;
	const current = rows.find((row) => row.kind === 'current');
	if (current) {
		try {
			const project = current.project;
			if (validateSoundscaperProject(project)) return project;
		}
		catch { return true; }
	}
	return null;
}

export function hasSoundscaperProjectRecoveryEvidence(rows: readonly ProjectRecoveryCandidate[], error: unknown): boolean {
	return readSoundscaperProjectRecoveryEvidence(rows, error) === true;
}

export class SoundscaperDesktopProjectLibraryCommittedError extends Error {
	readonly committed = true;
	readonly operation: 'delete' | 'duplicate' | 'publication';
	readonly projectId: string;

	constructor(
		operation: 'delete' | 'duplicate' | 'publication',
		projectId: string,
		cause: unknown,
	) {
		super(`The Soundscaper desktop  ${operation} committed, but renderer reconciliation failed.`, { cause });
		this.name = 'SoundscaperDesktopProjectLibraryCommittedError';
		this.operation = operation;
		this.projectId = projectId;
	}
}

export class SoundscaperDesktopProjectLibraryIndeterminateError extends Error {
	readonly outcome = 'indeterminate';
	readonly operation: 'delete' | 'duplicate' | 'publication';
	readonly projectId: string;

	constructor(
		operation: 'delete' | 'duplicate' | 'publication',
		projectId: string,
		primary: unknown,
		recovery: unknown,
	) {
		super(`The Soundscaper desktop  ${operation} outcome is indeterminate.`, {
			cause: new AggregateError([primary, recovery], 'Main acknowledgement recovery was inconclusive.'),
		});
		this.name = 'SoundscaperDesktopProjectLibraryIndeterminateError';
		this.operation = operation;
		this.projectId = projectId;
	}
}
