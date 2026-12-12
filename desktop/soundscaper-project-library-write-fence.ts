/* SPDX-License-Identifier: AGPL-3.0-only */

import type { DatabaseSync } from 'node:sqlite';

import {
	assertDesktopExpectedProjectDocument,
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

export interface SoundscaperDesktopConditionalPublication {
	readonly fences: DesktopProjectWriteFences;
	readonly token: string;
	readonly expectedDocument: SoundscaperDesktopExpectedProjectDocument;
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
		const row = database.prepare(`
			SELECT document_json FROM project_revisions
			WHERE project_id = ? AND project_revision = ?
		`).get(projectId, expectedRevision) as { document_json?: unknown } | undefined;
		if (typeof row?.document_json !== 'string') throw new DesktopProjectWriteFenceConflict();
		if (row.document_json !== expectedDocument.serialized) {
			assertDesktopExpectedProjectDocument(expectedDocument.document, row.document_json);
		}
	} catch (error) {
		if (!(error instanceof DesktopProjectWriteFenceConflict)) throw error;
		throw new SoundscaperDesktopProjectLibraryPublicationRefusal(
			'write-fence', 'Soundscaper desktop fenced publication lost its expected document or writer',
		);
	}
}

export function assertSoundscaperDesktopPublicationPreflight(
	database: DatabaseSync, projectId: string, projectRevision: number,
): void {
	const row = database.prepare(`
		SELECT CASE
			WHEN EXISTS (SELECT 1 FROM publication_journal WHERE state IN ('prepared', 'materialized', 'committed'))
				THEN 'publication'
			WHEN EXISTS (SELECT 1 FROM metadata_journal WHERE state IN ('prepared', 'committed'))
				THEN 'metadata'
			WHEN EXISTS (SELECT 1 FROM project_revisions WHERE project_id = ? AND project_revision = ?)
				THEN 'occupied'
		END AS blocker
	`).get(projectId, projectRevision);
	switch (row?.blocker) {
		case 'publication': throw new Error('Soundscaper desktop baseline publication recovery is required');
		case 'metadata': throw new Error('Soundscaper desktop baseline metadata recovery is required before body publication');
		case 'occupied': throw new Error('Soundscaper desktop baseline next project revision is occupied');
	}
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
