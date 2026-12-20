/* SPDX-License-Identifier: AGPL-3.0-only */

import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';

import { parseScapeProjectDocument } from '../src/common/editor/scape-project-document.ts';
import {
	DesktopProjectWriteFenceConflict,
	type DesktopProjectWriteFences,
} from './project-library-write-fence.ts';
import { findSoundscaperDesktopLibraryProject } from './soundscaper-project-library-metadata.ts';
import {
	SoundscaperDesktopProjectLibraryPublicationRefusal,
	soundscaperDesktopProjectLibraryPublicationRefusalCode,
} from './soundscaper-project-library-publication-contract.ts';
import { readSoundscaperDesktopProjectLibraryMetadataSnapshot } from
	'./soundscaper-project-library-publication-persistence.ts';
import type { SoundscaperDesktopExpectedProjectDocument } from './soundscaper-project-library-publication-transport.ts';

const predecessorStatements = new WeakMap<DatabaseSync, StatementSync>();
const preflightStatements = new WeakMap<DatabaseSync, StatementSync>();

export interface SoundscaperDesktopConditionalPublication {
	readonly fences: DesktopProjectWriteFences;
	readonly token: string;
	readonly expectedDocument: SoundscaperDesktopExpectedProjectDocument;
}

export class SoundscaperDesktopMetadataRecoveryRequired extends Error {
	constructor() { super('Soundscaper desktop baseline metadata recovery is required before body publication'); }
}

/** Called inside the same SQLite transaction that makes the revision current. */
export function assertSoundscaperDesktopFencedPublication(
	database: DatabaseSync,
	projectId: string,
	{ fences, token, expectedDocument }: SoundscaperDesktopConditionalPublication,
	expectedRevision: number,
): void {
	try {
		fences.assertCurrent(projectId, token);
		const row = readFenceQuery(database, predecessorStatements, `
			SELECT document_json FROM project_revisions
			WHERE project_id = ? AND project_revision = ?
		`, projectId, expectedRevision);
		if (typeof row?.document_json !== 'string') throw new DesktopProjectWriteFenceConflict();
		if (row.document_json !== expectedDocument.serialized) {
			assertExpectedSoundscaperDocument(expectedDocument.document, row.document_json);
		}
	} catch (error) {
		if (!(error instanceof DesktopProjectWriteFenceConflict)) throw error;
		throw new SoundscaperDesktopProjectLibraryPublicationRefusal(
			'write-fence', 'Soundscaper desktop fenced publication lost its expected document or writer',
		);
	}
}

function assertExpectedSoundscaperDocument(expected: unknown, document: string): void {
	let current: unknown;
	try { current = parseScapeProjectDocument(document); }
	catch { throw new DesktopProjectWriteFenceConflict(); }
	if (!isDeepStrictEqual(current, expected)) throw new DesktopProjectWriteFenceConflict();
}

export function assertSoundscaperDesktopPublicationPreflight(
	database: DatabaseSync, projectId: string, projectRevision: number,
): void {
	const row = readFenceQuery(database, preflightStatements, `
		SELECT CASE
			WHEN EXISTS (SELECT 1 FROM publication_journal WHERE state IN ('prepared', 'materialized', 'committed'))
				THEN 'publication'
			WHEN EXISTS (SELECT 1 FROM metadata_journal WHERE state IN ('prepared', 'committed'))
				THEN 'metadata'
			WHEN EXISTS (SELECT 1 FROM project_revisions WHERE project_id = ? AND project_revision = ?)
				THEN 'occupied'
		END AS blocker
	`, projectId, projectRevision);
	switch (row?.blocker) {
		case 'publication': throw new Error('Soundscaper desktop baseline publication recovery is required');
		case 'metadata': throw new SoundscaperDesktopMetadataRecoveryRequired();
		case 'occupied': throw new Error('Soundscaper desktop baseline next project revision is occupied');
	}
}

function readFenceQuery(database: DatabaseSync, statements: WeakMap<DatabaseSync, StatementSync>,
	sql: string, projectId: string, revision: number) {
	const current = statements.get(database);
	if (current) {
		try { return current.get(projectId, revision); }
		catch (error) {
			// Closing and reopening SQLite finalizes the statement for the old connection.
			if (!(error instanceof Error && 'code' in error
				&& error.code === 'ERR_INVALID_STATE' && error.message === 'statement has been finalized')) throw error;
		}
	}
	const select = database.prepare(sql);
	statements.set(database, select);
	return select.get(projectId, revision);
}

/** Synchronous read-only CAS for an idempotent save, linearized in main. */
export function matchesSoundscaperDesktopFencedCurrent(
	database: DatabaseSync, projectId: string, conditional: SoundscaperDesktopConditionalPublication,
): boolean {
	const { metadata } = readSoundscaperDesktopProjectLibraryMetadataSnapshot(database);
	const current = findSoundscaperDesktopLibraryProject(metadata, projectId);
	if (!current) return false;
	try {
		assertSoundscaperDesktopFencedPublication(database, projectId, conditional, current.projectRevision);
		return true;
	} catch (error) {
		if (soundscaperDesktopProjectLibraryPublicationRefusalCode(error) === 'write-fence') return false;
		throw error;
	}
}
