/* SPDX-License-Identifier: AGPL-3.0-only */

import { createHash } from 'node:crypto';
import { lstatSync, unlinkSync, type BigIntStats } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { withProjectLibraryImmediateTransaction } from './project-library-immediate-transaction.ts';
import { isAbsolute, relative, resolve, sep } from 'node:path';

import type {
	SoundscaperDesktopProjectLibraryPaths,
} from './soundscaper-project-library-contract.ts';
import {
	assertSoundscaperDesktopProjectLibraryDatabaseIdentity,
} from './soundscaper-project-library-database.ts';
import {
	parseSoundscaperDesktopLibraryMetadataJson,
	validateSoundscaperDesktopLibraryMetadata,
	type SoundscaperDesktopLibraryMedia,
	type SoundscaperDesktopLibraryMetadata,
} from './soundscaper-project-library-metadata.ts';
import {
	readSoundscaperDesktopProjectLibraryMetadataSnapshotFromRow, resolveSoundscaperDesktopProjectLibraryMetadata,
} from './soundscaper-project-library-metadata-reader.ts';
import type { SoundscaperDesktopProjectLibraryLease } from './soundscaper-project-library-persistence-codecs.ts';
import {
	assertSoundscaperDesktopProjectLibraryPublicationLease,
	readSoundscaperDesktopProjectLibraryPendingPublication,
} from './soundscaper-project-library-publication-persistence.ts';
import {
	validateSoundscaperDesktopProjectLibraryTransferBody,
} from './soundscaper-project-library-transfer-contract.ts';

const MAXIMUM_CACHED_COMPLETED_INVENTORIES = 32;
const MAXIMUM_CACHED_COMPLETED_INVENTORY_CHARACTERS = 4 * 1024 * 1024;
const RECLAMATION_BATCH_SIZE = 16;
const completedInventoryProofs = new WeakMap<DatabaseSync, ReadonlyMap<string, readonly string[]>>();
const retainedRootStatements = new WeakMap<DatabaseSync, Map<string, StatementSync>>();

export interface SoundscaperDesktopProjectLibraryReclamationResult {
	readonly projectFiles: number;
	readonly mediaFiles: number;
}

interface ReclamationRow {
	readonly relativeFile: string;
	readonly role: 'project' | 'media';
}

/** Reclaim a crashed upload's private stages after journal recovery and before session admission. */
export async function reclaimUnjournaledSoundscaperDesktopPublicationStages(
	database: DatabaseSync,
	paths: Readonly<SoundscaperDesktopProjectLibraryPaths>,
	lease: Readonly<SoundscaperDesktopProjectLibraryLease>,
): Promise<void> {
	const directory = resolve(paths.libraryRoot, 'stage');
	try {
		if (!(await lstat(paths.libraryRoot)).isDirectory() || !(await lstat(directory)).isDirectory()) return;
		const entries = await readdir(directory, { withFileTypes: true });
		const candidates = entries.filter((entry) => entry.isFile() && /^[a-f0-9]{48}-[0-9]{4}\.stage$/u.test(entry.name));
		if (candidates.length === 0) return;
		transaction(database, () => {
			assertSoundscaperDesktopProjectLibraryPublicationLease(database, lease, Date.now());
			if (readSoundscaperDesktopProjectLibraryPendingPublication(database)) return;
			// The immediate transaction prevents a new writer from taking over during unlink.
			if (!lstatSync(paths.libraryRoot).isDirectory() || !lstatSync(directory).isDirectory()) return;
			for (const { name } of candidates) {
				const path = resolve(directory, name);
				try { if (lstatSync(path).isFile()) unlinkSync(path); }
				catch (error) { if (errorCode(error) !== 'ENOENT') throw error; }
			}
		});
	} catch (error) {
		if (errorCode(error) !== 'ENOENT') reportReclamationError(error);
	}
}

/** Select the media owned by current project revisions, excluding a project being replaced. */
export function selectSoundscaperDesktopProjectLibraryCurrentMedia(
	database: DatabaseSync,
	metadataValue: unknown,
	excludedProjectId?: string,
): readonly Readonly<SoundscaperDesktopLibraryMedia>[] {
	assertSoundscaperDesktopProjectLibraryDatabaseIdentity(database);
	const metadata = resolveSoundscaperDesktopProjectLibraryMetadata(metadataValue)
		?? validateSoundscaperDesktopLibraryMetadata(metadataValue);
	const expected = metadata.projects.filter(({ projectId }) => projectId !== excludedProjectId)
		.map(({ projectId, projectRevision }) => [projectId, projectRevision] as const);
	if (expected.length === 0) return metadata.media.length === 0 ? metadata.media : Object.freeze([]);
	const rows = readRetainedRootRows(database, `
		SELECT revision.project_id IS NOT NULL AS present, ownership.body_id AS bodyId
		FROM json_each(?) AS expected
		LEFT JOIN project_revisions AS revision
			ON revision.project_id = json_extract(expected.value, '$[0]')
			AND revision.project_revision = json_extract(expected.value, '$[1]')
		LEFT JOIN project_revision_bodies AS ownership
			ON ownership.project_id = revision.project_id AND ownership.project_revision = revision.project_revision
	`, JSON.stringify(expected));
	const bodyIds = new Set<string>();
	for (const { present, bodyId } of rows) {
		if (present !== 1) {
			throw new Error('Soundscaper desktop baseline current project revision is absent during retention planning');
		}
		if (bodyId === null) continue;
		if (typeof bodyId !== 'string') {
			throw new TypeError('Soundscaper desktop baseline retained body identity is invalid');
		}
		bodyIds.add(bodyId);
	}
	if (bodyIds.size === metadata.media.length && metadata.media.every(({ id }) => bodyIds.has(id))) {
		return metadata.media;
	}
	const selected = metadata.media.filter(({ id }) => bodyIds.has(id));
	if (selected.length !== bodyIds.size) {
		throw new Error('Soundscaper desktop baseline current body is absent from metadata retention inventory');
	}
	return Object.freeze(selected);
}

/** Reclaim storage outside current metadata and every retained recovery/audit journal. */
export async function reclaimSoundscaperDesktopProjectLibraryStorage(
	database: DatabaseSync,
	paths: Readonly<SoundscaperDesktopProjectLibraryPaths>,
	reportError: (error: unknown) => void = reportReclamationError,
): Promise<Readonly<SoundscaperDesktopProjectLibraryReclamationResult>> {
	try { return await reclaimStorage(database, paths); }
	catch (error) {
		try { reportError(error); } catch { /* The reclamation failure remains authoritative. */ }
		throw error;
	}
}

async function reclaimStorage(
	database: DatabaseSync,
	paths: Readonly<SoundscaperDesktopProjectLibraryPaths>,
): Promise<Readonly<SoundscaperDesktopProjectLibraryReclamationResult>> {
	assertSoundscaperDesktopProjectLibraryDatabaseIdentity(database);
	const queued = transaction(database, () => queueUnreferenced(database, retainedRoots(database)));
	if (queued.length === 0) return Object.freeze({ projectFiles: 0, mediaFiles: 0 });
	const pendingPublication = database.prepare(`SELECT 1 FROM publication_journal
		WHERE state IN ('prepared', 'materialized', 'committed') LIMIT 1`);
	const unownedReceipt = database.prepare(`SELECT 1 FROM storage_reclamation
		WHERE relative_file = ? AND role = ?
		AND (role <> 'project' OR NOT EXISTS (
			SELECT 1 FROM project_revisions WHERE relative_file = substr(storage_reclamation.relative_file, 10)
		)) AND (role <> 'media' OR NOT EXISTS (
			SELECT 1 FROM managed_bodies WHERE relative_file = substr(storage_reclamation.relative_file, 7)
		))`);
	const retireReceipt = database.prepare('DELETE FROM storage_reclamation WHERE relative_file = ? AND role = ?');
	const removed: ReclamationRow[] = [];
	const failures: unknown[] = [];
	for (let offset = 0; offset < queued.length; offset += RECLAMATION_BATCH_SIZE) {
		const results = await Promise.allSettled(queued.slice(offset, offset + RECLAMATION_BATCH_SIZE).map(async row => {
			const path = reclamationPath(paths, row);
			return { row, path, observed: await inspectReclamationFile(paths, path) };
		}));
		const inspected: { readonly row: ReclamationRow; readonly path: string; readonly observed: BigIntStats | null }[] = [];
		for (const result of results) {
			if (result.status === 'fulfilled') inspected.push(result.value);
			else failures.push(result.reason);
		}
		if (inspected.length === 0) continue;
		transaction(database, () => {
			// Publication can link a new file before its committed ownership rows exist.
			if (pendingPublication.get()) return;
			for (const { row, path, observed } of inspected) {
				if (!unownedReceipt.get(row.relativeFile, row.role)) continue;
				let reclaimed = true;
				try {
					const entry = lstatSync(path, { bigint: true, throwIfNoEntry: false });
					if (entry) {
						assertReclamationFile(entry);
						reclaimed = observed !== null && entry.dev === observed.dev && entry.ino === observed.ino
							&& entry.size === observed.size && entry.mtimeNs === observed.mtimeNs && entry.ctimeNs === observed.ctimeNs;
						if (reclaimed) unlinkSync(path);
					}
				} catch (error) {
					if (errorCode(error) !== 'ENOENT') { failures.push(error); continue; }
				}
				// A replaced file cannot inherit a deletion receipt from the preceding file.
				retireReceipt.run(row.relativeFile, row.role);
				if (reclaimed) removed.push(row);
			}
		});
	}
	if (failures.length === 1) throw failures[0];
	if (failures.length > 1) throw new AggregateError(failures, 'Soundscaper project-library reclamation failed');
	return Object.freeze({
		projectFiles: removed.filter(({ role }) => role === 'project').length,
		mediaFiles: removed.filter(({ role }) => role === 'media').length,
	});
}

function reportReclamationError(error: unknown): void {
	console.error('Soundscaper project-library reclamation failed:', error);
}

async function inspectReclamationFile(
	paths: Readonly<SoundscaperDesktopProjectLibraryPaths>,
	path: string,
): Promise<BigIntStats | null> {
	const root = resolve(paths.libraryRoot);
	const parts = relative(root, path).split(sep);
	let parent = root;
	try {
		const rootEntry = await lstat(parent);
		if (!rootEntry.isDirectory() || rootEntry.isSymbolicLink()) {
			throw new TypeError('Soundscaper desktop baseline reclamation root is not a real directory');
		}
		for (const part of parts.slice(0, -1)) {
			parent = resolve(parent, part);
			const entry = await lstat(parent);
			if (!entry.isDirectory() || entry.isSymbolicLink()) {
				throw new TypeError('Soundscaper desktop baseline reclamation scope contains a non-directory');
			}
		}
		const entry = await lstat(path, { bigint: true });
		assertReclamationFile(entry);
		return entry;
	} catch (error) {
		if (errorCode(error) === 'ENOENT') return null;
		throw error;
	}
}

function assertReclamationFile(entry: Pick<Awaited<ReturnType<typeof lstat>>, 'isFile' | 'isSymbolicLink'>): void {
	if (!entry.isFile() || entry.isSymbolicLink()) {
		throw new TypeError('Soundscaper desktop baseline reclamation target is not a regular file');
	}
}

function retainedRoots(database: DatabaseSync): Readonly<{
	revisions: ReadonlySet<string>;
	bodies: ReadonlySet<string>;
}> {
	const metadata = retainedMetadata(database);
	const revisions = new Set<string>();
	const bodies = new Set<string>();
	for (const snapshot of metadata) {
		for (const project of snapshot.projects) {
			revisions.add(revisionKey(project.projectId, project.projectRevision));
		}
		for (const media of snapshot.media) bodies.add(media.id);
	}
	const retainedPublications = readRetainedRootRows(database, `
		SELECT project_id AS projectId, project_revision AS projectRevision, bodies_json AS bodiesJson
		FROM publication_journal WHERE state = 'complete'
	`);
	const previousInventories = completedInventoryProofs.get(database);
	const inventories = new Map<string, readonly string[]>();
	let retainedInventoryCharacters = 0;
	for (const publication of retainedPublications) {
		if (typeof publication.projectId !== 'string' || typeof publication.projectRevision !== 'number') {
			throw new TypeError('Soundscaper desktop baseline retained publication identity is invalid');
		}
		revisions.add(revisionKey(publication.projectId, publication.projectRevision));
		const inventory = publication.bodiesJson;
		if (typeof inventory !== 'string') throw new TypeError('Soundscaper desktop baseline retained publication body inventory is invalid');
		if (inventories.has(inventory)) continue;
		// Reuse validation only after reading the exact completed inventory from SQLite.
		const bodyIds = previousInventories?.get(inventory) ?? retainedPublicationBodyIds(inventory);
		let characters = inventory.length;
		for (const bodyId of bodyIds) {
			bodies.add(bodyId);
			characters += bodyId.length;
		}
		if (inventories.size < MAXIMUM_CACHED_COMPLETED_INVENTORIES
			&& retainedInventoryCharacters + characters <= MAXIMUM_CACHED_COMPLETED_INVENTORY_CHARACTERS) {
			inventories.set(inventory, bodyIds);
			retainedInventoryCharacters += characters;
		}
	}
	const ownership = readRetainedRootRows(database, `
		SELECT project_id AS projectId, project_revision AS projectRevision, body_id AS bodyId
		FROM project_revision_bodies
	`);
	for (const row of ownership) {
		if (typeof row.projectId === 'string' && typeof row.projectRevision === 'number'
			&& typeof row.bodyId === 'string'
			&& revisions.has(revisionKey(row.projectId, row.projectRevision))) bodies.add(row.bodyId);
	}
	completedInventoryProofs.set(database, inventories);
	return Object.freeze({ revisions, bodies });
}

function* retainedMetadata(database: DatabaseSync): Generator<Readonly<SoundscaperDesktopLibraryMetadata>> {
	const rows = readRetainedRootRows(database, `
		SELECT json, digest, revision, published_at_ms AS publishedAtMs, 1 AS currentRow FROM library_metadata
		UNION ALL SELECT previous_json, previous_digest, NULL, NULL, 0 FROM metadata_journal
			WHERE state IN ('prepared', 'committed')
		UNION ALL SELECT next_json, next_digest, NULL, NULL, 0 FROM metadata_journal
			WHERE state IN ('prepared', 'committed')
		UNION ALL SELECT previous_metadata_json, previous_metadata_digest, NULL, NULL, 0 FROM publication_journal
			WHERE state IN ('prepared', 'materialized', 'committed')
		UNION ALL SELECT next_metadata_json, next_metadata_digest, NULL, NULL, 0 FROM publication_journal
			WHERE state IN ('prepared', 'materialized', 'committed')
	`);
	for (const row of rows) {
		if (row.currentRow === 1) {
			yield readSoundscaperDesktopProjectLibraryMetadataSnapshotFromRow(database, row).metadata;
			continue;
		}
		if (typeof row.json !== 'string' || typeof row.digest !== 'string'
			|| createHash('sha256').update(row.json, 'utf8').digest('hex') !== row.digest) {
			throw new Error('Soundscaper desktop baseline retained metadata journal integrity is invalid');
		}
		yield parseSoundscaperDesktopLibraryMetadataJson(row.json);
	}
}

function readRetainedRootRows(database: DatabaseSync, sql: string, ...args: SQLInputValue[]): ReturnType<StatementSync['iterate']> {
	let statements = retainedRootStatements.get(database);
	if (!statements) {
		statements = new Map();
		retainedRootStatements.set(database, statements);
	}
	const cached = statements.get(sql);
	if (cached) {
		try { return cached.iterate(...args); }
		catch (error) {
			// Reopening the same DatabaseSync object finalizes its old statement handles.
			if (!(error instanceof Error && 'code' in error
				&& error.code === 'ERR_INVALID_STATE' && error.message === 'statement has been finalized')) throw error;
		}
	}
	const statement = database.prepare(sql);
	statements.set(sql, statement);
	return statement.iterate(...args);
}

function retainedPublicationBodyIds(value: string): readonly string[] {
	let parsed: unknown;
	try { parsed = JSON.parse(value) as unknown; }
	catch (error) {
		throw new TypeError('Soundscaper desktop baseline retained publication body inventory is invalid', { cause: error });
	}
	if (!Array.isArray(parsed) || parsed.length > 4_094) {
		throw new TypeError('Soundscaper desktop baseline retained publication body inventory is invalid');
	}
	return parsed.map((candidate) => {
		if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
			throw new TypeError('Soundscaper desktop baseline retained publication body is invalid');
		}
		const record = candidate as Record<string, unknown>;
		const descriptor = validateSoundscaperDesktopProjectLibraryTransferBody(record.descriptor);
		if (record.bodyId !== descriptor.bindingId) {
			throw new Error('Soundscaper desktop baseline retained publication body identity changed');
		}
		return descriptor.bindingId;
	});
}

function queueUnreferenced(
	database: DatabaseSync,
	roots: Readonly<{ revisions: ReadonlySet<string>; bodies: ReadonlySet<string> }>,
): readonly ReclamationRow[] {
	const queue = database.prepare(`
		INSERT OR IGNORE INTO storage_reclamation
		(relative_file, role, created_at_ms) VALUES (?, ?, ?)
	`);
	const revisions = database.prepare(`
		SELECT project_id AS projectId, project_revision AS projectRevision,
			relative_file AS relativeFile, published_at_ms AS publishedAtMs
		FROM project_revisions
	`).iterate() as Iterable<{
		projectId: string; projectRevision: number; relativeFile: string; publishedAtMs: number;
	}>;
	// Consume the inventory before modifying its table in this transaction.
	const unretainedRevisions = [];
	for (const row of revisions) {
		if (!roots.revisions.has(revisionKey(row.projectId, row.projectRevision))) unretainedRevisions.push(row);
	}
	if (unretainedRevisions.length > 0) {
		const deleteOwnership = database.prepare(`
			DELETE FROM project_revision_bodies WHERE project_id = ? AND project_revision = ?
		`);
		const deleteRevision = database.prepare(`
			DELETE FROM project_revisions WHERE project_id = ? AND project_revision = ?
		`);
		for (const row of unretainedRevisions) {
			deleteOwnership.run(row.projectId, row.projectRevision);
			deleteRevision.run(row.projectId, row.projectRevision);
			queue.run(`projects/${row.relativeFile}`, 'project', row.publishedAtMs);
		}
	}
	const bodies = database.prepare(`
		SELECT body_id AS bodyId, relative_file AS relativeFile, published_at_ms AS publishedAtMs
		FROM managed_bodies
	`).iterate() as Iterable<{ bodyId: string; relativeFile: string; publishedAtMs: number }>;
	const unretainedBodies = [];
	for (const row of bodies) {
		if (!roots.bodies.has(row.bodyId)) unretainedBodies.push(row);
	}
	if (unretainedBodies.length > 0) {
		const ownership = database.prepare('SELECT DISTINCT body_id AS bodyId FROM project_revision_bodies');
		const owned = new Set(ownership.all().map(({ bodyId }) => bodyId));
		const deleteBody = database.prepare('DELETE FROM managed_bodies WHERE body_id = ?');
		for (const row of unretainedBodies) {
			if (owned.has(row.bodyId)) continue;
			deleteBody.run(row.bodyId);
			queue.run(`media/${row.relativeFile}`, 'media', row.publishedAtMs);
		}
	}
	discardReintroducedPaths(database);
	const queued = database.prepare(`
		SELECT relative_file AS relativeFile, role FROM storage_reclamation ORDER BY relative_file
	`).all() as { relativeFile: unknown; role: unknown }[];
	return Object.freeze(queued.map((row) => {
		if (typeof row.relativeFile !== 'string' || (row.role !== 'project' && row.role !== 'media')) {
			throw new TypeError('Soundscaper desktop baseline reclamation journal row is invalid');
		}
		return Object.freeze({ relativeFile: row.relativeFile, role: row.role });
	}));
}

function discardReintroducedPaths(database: DatabaseSync): void {
	database.exec(`
		DELETE FROM storage_reclamation
		WHERE (role = 'project' AND substr(relative_file, 1, 9) = 'projects/' AND EXISTS (
			SELECT 1 FROM project_revisions
			WHERE relative_file = substr(storage_reclamation.relative_file, 10)
		)) OR (role = 'media' AND substr(relative_file, 1, 6) = 'media/' AND EXISTS (
			SELECT 1 FROM managed_bodies
			WHERE relative_file = substr(storage_reclamation.relative_file, 7)
		))
	`);
}

function reclamationPath(
	paths: Readonly<SoundscaperDesktopProjectLibraryPaths>,
	row: ReclamationRow,
): string {
	const prefix = row.role === 'project' ? 'projects/' : 'media/';
	if (!row.relativeFile.startsWith(prefix)) {
		throw new Error('Soundscaper desktop baseline reclamation role and path disagree');
	}
	const root = resolve(paths.libraryRoot);
	const candidate = resolve(root, ...row.relativeFile.split('/'));
	const child = relative(root, candidate);
	if (!child || child === '..' || child.startsWith(`..${sep}`) || isAbsolute(child)) {
		throw new Error('Soundscaper desktop baseline reclamation path leaves its library root');
	}
	return candidate;
}

function revisionKey(projectId: string, revision: number): string {
	return `${projectId}\0${String(revision)}`;
}

function transaction<Result>(database: DatabaseSync, operation: () => Result): Result {
	if (database.isTransaction) throw new Error('Soundscaper desktop baseline reclamation cannot nest a transaction');
	return withProjectLibraryImmediateTransaction(database, operation);
}

function errorCode(error: unknown): string | null {
	return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
		? error.code
		: null;
}
