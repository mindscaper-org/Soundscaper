/* SPDX-License-Identifier: AGPL-3.0-only */

import type { DatabaseSync, StatementSync } from 'node:sqlite';

import type { SoundscaperDesktopLibraryMetadata } from './soundscaper-project-library-metadata.ts';
import {
	type SoundscaperDesktopProjectLibraryMetadataRow as MetadataRow,
	validateSoundscaperDesktopProjectLibraryMetadataIntegrity as validateMetadataIntegrity,
	validateSoundscaperDesktopProjectLibraryMetadataRow as validateMetadataRow,
} from './soundscaper-project-library-persistence-codecs.ts';
import { isObjectValue } from '../src/common/foundation/object-value.ts';

interface ValidatedMetadataSnapshot {
	readonly metadata: Readonly<SoundscaperDesktopLibraryMetadata>;
	readonly row: MetadataRow;
}

const readers = new WeakMap<DatabaseSync, () => ValidatedMetadataSnapshot>();
const snapshots = new WeakMap<DatabaseSync, ValidatedMetadataSnapshot>();
const verifiedMetadata = new WeakMap<object, Readonly<SoundscaperDesktopLibraryMetadata>>();
// Let recovery recognize row validation failures without changing the catalog's original errors.
const damagedMetadataErrors = new WeakSet<Error>();

export function isSoundscaperDesktopProjectLibraryMetadataDamage(error: unknown): boolean {
	return error instanceof Error && damagedMetadataErrors.has(error);
}

export function resolveSoundscaperDesktopProjectLibraryMetadata(
	value: unknown,
): Readonly<SoundscaperDesktopLibraryMetadata> | undefined {
	return isObjectValue(value) ? verifiedMetadata.get(value) : undefined;
}

/** Prove a journal's previous catalog against the exact row already admitted on this connection. */
export function findCachedSoundscaperDesktopLibraryMetadata(
	database: DatabaseSync, revision: number, json: string, digest: string,
): Readonly<SoundscaperDesktopLibraryMetadata> | undefined {
	const snapshot = snapshots.get(database);
	return snapshot?.row.revision === revision && snapshot.row.json === json && snapshot.row.digest === digest
		? snapshot.metadata : undefined;
}

export function createSoundscaperDesktopProjectLibraryMetadataReader(
	database: DatabaseSync,
): () => ValidatedMetadataSnapshot {
	const existing = readers.get(database);
	if (existing) return existing;
	let selectMetadata: StatementSync | undefined;
	const read = (): ValidatedMetadataSnapshot => {
		selectMetadata ??= database.prepare(`
			SELECT revision, json, digest, published_at_ms AS publishedAtMs
			FROM library_metadata WHERE singleton = 1
		`);
		return readSoundscaperDesktopProjectLibraryMetadataSnapshotFromRow(database, selectMetadata.get());
	};
	readers.set(database, read);
	return read;
}

/** Reuse current catalog validation only when every field matches a freshly observed SQLite row. */
export function readSoundscaperDesktopProjectLibraryMetadataSnapshotFromRow(
	database: DatabaseSync,
	raw: Record<string, unknown> | undefined,
): ValidatedMetadataSnapshot {
	const cached = snapshots.get(database);
	if (raw && cached) {
		const { revision, json, digest, publishedAtMs } = cached.row;
		if (raw.revision === revision && raw.json === json && raw.digest === digest
			&& raw.publishedAtMs === publishedAtMs) return cached;
	}
	try {
		if (!raw) throw new Error('Soundscaper desktop baseline metadata row is missing');
		const row = validateMetadataRow(raw, 'persisted baseline metadata');
		const metadata = validateMetadataIntegrity(row, 'Soundscaper desktop baseline metadata');
		// Only the detached, frozen result of exact row validation can be reused by native bundle reads.
		verifiedMetadata.set(metadata, metadata);
		const snapshot = Object.freeze({ metadata, row });
		snapshots.set(database, snapshot);
		return snapshot;
	} catch (error) {
		if (error instanceof Error) damagedMetadataErrors.add(error);
		throw error;
	}
}
