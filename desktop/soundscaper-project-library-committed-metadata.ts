/* SPDX-License-Identifier: AGPL-3.0-only */

import type { DatabaseSync } from 'node:sqlite';
import { readSoundscaperDesktopProjectLibraryMetadataSnapshot } from './soundscaper-project-library-publication-persistence.ts';
import {
	sameSoundscaperDesktopProjectLibraryMetadataSnapshot, validateSoundscaperDesktopProjectLibraryJournalRow,
	type SoundscaperDesktopProjectLibraryLease,
} from './soundscaper-project-library-persistence-codecs.ts';

export type SoundscaperDesktopMetadataSettlement = (lease: SoundscaperDesktopProjectLibraryLease, expectedRevision: number) => boolean;

/** Prove that the blocking metadata journal is this lease's already-published predecessor. */
export function settleOwnedSoundscaperDesktopCommittedMetadata(
	database: DatabaseSync,
	lease: SoundscaperDesktopProjectLibraryLease,
	expectedRevision: number,
	transact: (operation: () => boolean) => boolean,
	settle: (transactionId: string) => void,
): boolean {
	const candidate = database.prepare(`SELECT journal.* FROM metadata_journal AS journal
		WHERE journal.state = 'committed' AND journal.lease_id = ? AND journal.fencing_token = ? AND journal.next_revision = ?
		AND NOT EXISTS (SELECT 1 FROM metadata_journal AS pending
			WHERE pending.state IN ('prepared', 'committed') AND pending.transaction_id <> journal.transaction_id)
		AND NOT EXISTS (SELECT 1 FROM publication_journal WHERE state IN ('prepared', 'materialized', 'committed'))`);
	const findOwnedCommit = () => {
		const row = candidate.get(lease.leaseId, lease.fencingToken, expectedRevision);
		if (!row) return null;
		const journal = validateSoundscaperDesktopProjectLibraryJournalRow(row);
		const current = readSoundscaperDesktopProjectLibraryMetadataSnapshot(database).row;
		return sameSoundscaperDesktopProjectLibraryMetadataSnapshot(current, journal.next) ? journal.transactionId : null;
	};
	const transactionId = findOwnedCommit();
	return transactionId !== null && transact(() => {
		if (findOwnedCommit() !== transactionId) return false;
		settle(transactionId);
		return true;
	});
}
