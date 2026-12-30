/* SPDX-License-Identifier: AGPL-3.0-only */

import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { parseScapeProjectDocument } from '../src/common/editor/scape-project-document.ts';
import type { ProjectRecoveryCandidate, ProjectRecoverySummary } from '../src/common/editor/storage/project-recovery-repository.ts';
import { readClosedDomainField, readClosedDomainRecord } from '../src/common/foundation/closed-domain-value.ts';
import { soundscaperDesktopRecoveryCandidateKey } from '../src/soundscaper/desktop-project-recovery-bridge.ts';
import type { SoundscaperDesktopLibraryProject } from './soundscaper-project-library-metadata.ts';
import { validateSoundscaperDesktopProjectLibraryProjectId } from './soundscaper-project-library-transfer-contract.ts';
import { isNonArrayObject } from '../src/common/foundation/non-array-object.ts';
import { isSafeIntegerInRange } from '../src/common/foundation/safe-integer-range.ts';
import { thrownValueMessage } from '../src/common/foundation/thrown-value-message.ts';

const MAXIMUM_DOCUMENT_BYTES = 256 * 1024 * 1024;
// SQLite's integer range is wider than the revision numbers the Recovery bridge can select.
const MAXIMUM_RECOVERY_REVISION = Number.MAX_SAFE_INTEGER;
const MAXIMUM_RECOVERY_REVISIONS = 32;
const MAXIMUM_RECOVERY_PROJECTS = 4_096;
const MAXIMUM_CACHED_TITLES = 128;
const MAXIMUM_CACHED_TITLE_DOCUMENT_CHARACTERS = 4 * 1024 * 1024;
const MAXIMUM_CACHED_SUMMARY_CHARACTERS = 4 * 1024 * 1024;
const MAXIMUM_CACHED_DIGEST_DOCUMENT_CHARACTERS = 4 * 1024 * 1024;
const SELECTION_FIELDS = ['projectId', 'revision'] as const;

interface RecoveryTitle {
	readonly revision: number;
	readonly document: string;
	readonly title: string | null;
}

interface RecoveryStatements {
	readonly maximumStoredDocumentBytes: number;
	history?: StatementSync;
	selected?: StatementSync;
	projects?: StatementSync;
	latest?: StatementSync;
	summaryVersion?: StatementSync;
	summaryTemporarySchema?: StatementSync;
	summarySnapshot?: Readonly<{ version: string; summaries: readonly ProjectRecoverySummary[] }>;
}

type CurrentRecoveryProject = Pick<SoundscaperDesktopLibraryProject, 'projectRevision' | 'sha256'>;

const recoveryStatements = new WeakMap<DatabaseSync, RecoveryStatements>();
const recoveryTitles = new WeakMap<DatabaseSync, ReadonlyMap<string, RecoveryTitle>>();
const recoveryDigests = new WeakMap<DatabaseSync, { byDocument: Map<string, string>; characters: number }>();

export function validateSoundscaperDesktopRecoveryCandidateSelection(value: unknown): Readonly<{ projectId: string; revision: number }> {
	const name = 'The desktop recovery candidate selection';
	const selection = readClosedDomainRecord(value, name, SELECTION_FIELDS);
	const projectId = validateSoundscaperDesktopProjectLibraryProjectId(readClosedDomainField(selection, 'projectId', name));
	const revision = readClosedDomainField(selection, 'revision', name);
	if (typeof revision !== 'number' || !isSafeIntegerInRange(revision, 0)) {
		throw new TypeError('The desktop recovery candidate revision is invalid.');
	}
	return { projectId, revision };
}

/** Recover from the independent SQLite document snapshot when ordinary file/bundle verification fails. */
export function readSoundscaperDesktopProjectRecoveryCandidates(
	database: DatabaseSync, projectIdValue: string, current: CurrentRecoveryProject | null = null,
): readonly ProjectRecoveryCandidate[] {
	const projectId = validateSoundscaperDesktopProjectLibraryProjectId(projectIdValue);
	return readWithRecoveryStatements(database, statements => {
		const history = statements.history ??= database.prepare(`SELECT project_revision, project_sha256,
			CASE WHEN octet_length(document_json) <= ? THEN document_json END AS document_json
			FROM project_revisions WHERE project_id = ? AND project_revision BETWEEN 0 AND ?
			ORDER BY project_revision DESC LIMIT ?`);
		const rows = history.iterate(statements.maximumStoredDocumentBytes, projectId,
			MAXIMUM_RECOVERY_REVISION, MAXIMUM_RECOVERY_REVISIONS);
		return Array.from(rows, row => recoveryCandidate(database, row, projectId, current));
	});
}

/** Recheck one selection within the same bounded history window exposed for inspection. */
export function readSoundscaperDesktopProjectRecoveryCandidate(
	database: DatabaseSync, selection: ReturnType<typeof validateSoundscaperDesktopRecoveryCandidateSelection>, current: CurrentRecoveryProject | null,
): ProjectRecoveryCandidate | null {
	const { projectId, revision } = selection;
	const row = readWithRecoveryStatements(database, statements => {
		const selected = statements.selected ??= database.prepare(`SELECT project_revision, project_sha256,
			CASE WHEN octet_length(document_json) <= ? THEN document_json END AS document_json
			FROM project_revisions WHERE project_id = ? AND project_revision = ?
			AND project_revision IN (
				SELECT project_revision FROM project_revisions WHERE project_id = ? AND project_revision BETWEEN 0 AND ?
				ORDER BY project_revision DESC LIMIT ?
			)`);
		return selected.get(statements.maximumStoredDocumentBytes, projectId, revision, projectId,
			MAXIMUM_RECOVERY_REVISION, MAXIMUM_RECOVERY_REVISIONS);
	});
	return row ? recoveryCandidate(database, row, projectId, current) : null;
}

function recoveryCandidate(
	database: DatabaseSync, row: Readonly<Record<string, unknown>>, projectId: string, current: CurrentRecoveryProject | null,
): ProjectRecoveryCandidate {
	const revision = Number(row.project_revision);
	const key = soundscaperDesktopRecoveryCandidateKey(projectId, revision);
	const kind = revision === current?.projectRevision ? 'current' as const : 'revision' as const;
	try {
		const { json, project } = readRecoveryDocument(row.document_json, projectId, revision);
		const digest = recoveryDocumentDigest(database, json);
		const candidate = { key, kind, revision, project };
		if (digest !== row.project_sha256) {
			return { ...candidate, diagnostic: 'The stored document checksum changed; review the repaired copy.' };
		}
		if (kind === 'current' && digest !== current?.sha256) {
			return { ...candidate, diagnostic: 'The stored document differs from the current catalog checksum. Review the repaired copy.' };
		}
		return candidate;
	} catch (error) {
		return { key, kind, revision, project: null,
			diagnostic: thrownValueMessage(error) };
	}
}

function recoveryDocumentDigest(database: DatabaseSync, document: string): string {
	const existing = recoveryDigests.get(database);
	const previous = existing?.byDocument.get(document);
	if (existing && previous !== undefined) {
		existing.byDocument.delete(document);
		existing.byDocument.set(document, previous);
		return previous;
	}
	const digest = createHash('sha256').update(document, 'utf8').digest('hex');
	if (document.length > MAXIMUM_CACHED_DIGEST_DOCUMENT_CHARACTERS) return digest;
	const cache = existing ?? { byDocument: new Map<string, string>(), characters: 0 };
	while (cache.byDocument.size >= MAXIMUM_RECOVERY_REVISIONS
		|| cache.characters + document.length > MAXIMUM_CACHED_DIGEST_DOCUMENT_CHARACTERS) {
		const oldest = cache.byDocument.keys().next().value!;
		cache.byDocument.delete(oldest);
		cache.characters -= oldest.length;
	}
	cache.byDocument.set(document, digest);
	cache.characters += document.length;
	if (!existing) recoveryDigests.set(database, cache);
	return digest;
}

export function listSoundscaperDesktopProjectRecoverySummaries(database: DatabaseSync): readonly ProjectRecoverySummary[] {
	return readWithRecoveryStatements(database, statements => {
		// A list read inside a write transaction may contain data that is later rolled back.
		const version = database.isTransaction ? null : recoverySummaryVersion(database, statements);
		const cached = statements.summarySnapshot;
		if (version !== null && cached?.version === version) return cached.summaries.map(summary => ({ ...summary }));
		const summaries = readRecoverySummaries(database, statements);
		if (version !== null) {
			const characters = summaries.reduce((size, { id, title }) => size + id.length + title.length, 0);
			if (characters <= MAXIMUM_CACHED_SUMMARY_CHARACTERS) {
				statements.summarySnapshot = { version, summaries: summaries.map(summary => ({ ...summary })) };
			} else delete statements.summarySnapshot;
		}
		return summaries;
	});
}

function recoverySummaryVersion(database: DatabaseSync, statements: RecoveryStatements): string | null {
	if (!statements.summaryVersion) {
		const version = database.prepare(`SELECT total_changes() AS localChanges, data_version AS externalVersion,
			(SELECT schema_version FROM pragma_schema_version) AS schemaVersion FROM pragma_data_version`);
		version.setReadBigInts(true);
		statements.summaryVersion = version;
	}
	const row = statements.summaryVersion.get();
	const temporarySchema = (statements.summaryTemporarySchema ??= database.prepare('PRAGMA temp.schema_version')).get()?.schema_version;
	if (typeof row?.localChanges !== 'bigint' || typeof row.externalVersion !== 'bigint'
		|| typeof row.schemaVersion !== 'bigint' || typeof temporarySchema !== 'number') return null;
	return `${row.localChanges}/${row.externalVersion}/${row.schemaVersion}/${temporarySchema}`;
}

function readRecoverySummaries(database: DatabaseSync, statements: RecoveryStatements): readonly ProjectRecoverySummary[] {
	const projects = statements.projects ??= database.prepare(`SELECT project_id, MAX(project_revision) AS revision
		FROM project_revisions WHERE project_revision BETWEEN 0 AND ?
		GROUP BY project_id ORDER BY project_id`);
	const latest = statements.latest ??= database.prepare(`SELECT document_json FROM project_revisions
		WHERE project_id = ? AND project_revision = ? AND octet_length(document_json) <= ?`);
	const rows = projects.iterate(MAXIMUM_RECOVERY_REVISION);
	const previous = recoveryTitles.get(database);
	const titles = new Map<string, RecoveryTitle>();
	let retainedCharacters = 0;
	const summaries: ProjectRecoverySummary[] = [];
	for (const row of rows) {
		// An unaddressable key cannot be selected for inspection in Recovery.
		const id = addressableRecoveryProjectId(row.project_id);
		if (id === null) continue;
		const revision = Number(row.revision);
		const document = latest.get(id, revision, statements.maximumStoredDocumentBytes)?.document_json;
		const cached = previous?.get(id);
		const title = cached && cached.revision === revision && cached.document === document
			? cached.title : readRecoveryTitle(document, id, revision);
		if (typeof document === 'string' && titles.size < MAXIMUM_CACHED_TITLES
			&& retainedCharacters + document.length <= MAXIMUM_CACHED_TITLE_DOCUMENT_CHARACTERS) {
			titles.set(id, { revision, document, title });
			retainedCharacters += document.length;
		}
		summaries.push({ id, title: title ?? 'Damaged project', revision });
		if (summaries.length === MAXIMUM_RECOVERY_PROJECTS) break;
	}
	recoveryTitles.set(database, titles);
	return summaries;
}

function readWithRecoveryStatements<Result>(database: DatabaseSync, read: (statements: RecoveryStatements) => Result): Result {
	const existing = recoveryStatements.get(database);
	if (existing) {
		try { return read(existing); }
		catch (error) {
			// Closing a connection finalizes its statements even if this DatabaseSync is reopened.
			if (!(error instanceof Error && 'code' in error && error.code === 'ERR_INVALID_STATE'
				&& error.message === 'statement has been finalized')) throw error;
		}
	}
	// Retain the exact JavaScript UTF-8 check for converted text from UTF-16 databases.
	const encoding = database.prepare('PRAGMA encoding').get()?.encoding;
	const statements: RecoveryStatements = { maximumStoredDocumentBytes: encoding === 'UTF-8'
		? MAXIMUM_DOCUMENT_BYTES : MAXIMUM_DOCUMENT_BYTES * 2 };
	recoveryStatements.set(database, statements);
	return read(statements);
}

function addressableRecoveryProjectId(value: unknown): string | null {
	try { return validateSoundscaperDesktopProjectLibraryProjectId(value); }
	catch (error) {
		if (!(error instanceof TypeError)) throw error;
		return null;
	}
}

function readRecoveryTitle(document: unknown, projectId: string, revision: number): string | null {
	try {
		const project = readRecoveryDocument(document, projectId, revision).project as Record<string, unknown> | null;
		return typeof project?.title === 'string' && project.title.trim() ? project.title : null;
	} catch { return null; }
}

function readRecoveryDocument(json: unknown, projectId: string, revision: number) {
	if (typeof json !== 'string' || Buffer.byteLength(json, 'utf8') > MAXIMUM_DOCUMENT_BYTES) {
		throw new Error('The desktop recovery document exceeds its supported size.');
	}
	const project = parseScapeProjectDocument(json, { currentProjectSchemaFamily: 'soundscaper' });
	if (isNonArrayObject(project)) {
		const { id, revision: documentRevision } = project as Record<string, unknown>;
		if (id !== projectId && addressableRecoveryProjectId(id) !== null) {
			throw new Error('The stored document belongs to a different project.');
		}
		if (typeof documentRevision === 'number' && isSafeIntegerInRange(documentRevision, 0) && documentRevision !== revision) {
			throw new Error('The stored document belongs to a different revision.');
		}
	}
	return { json, project };
}
