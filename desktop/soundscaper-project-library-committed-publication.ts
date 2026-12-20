/* SPDX-License-Identifier: AGPL-3.0-only */

import type { DatabaseSync } from 'node:sqlite';
import { sameSoundscaperDesktopProjectLibraryLease, type SoundscaperDesktopProjectLibraryLease } from './soundscaper-project-library-persistence-codecs.ts';
import type { SoundscaperDesktopProjectLibraryPublicationPlan } from './soundscaper-project-library-publication-contract.ts';
import { materializeSoundscaperDesktopProjectLibraryPublication, type SoundscaperDesktopProjectLibraryPublicationSnapshots } from './soundscaper-project-library-publication-files.ts';
import {
	assertSoundscaperDesktopProjectLibraryPublicationLease, readSoundscaperDesktopProjectLibraryPendingPublication,
	settleSoundscaperDesktopProjectLibraryPublication, type SoundscaperDesktopProjectLibraryPersistedPublication,
} from './soundscaper-project-library-publication-persistence.ts';
import { assertSoundscaperDesktopFencedPublication, type SoundscaperDesktopConditionalPublication } from './soundscaper-project-library-write-fence.ts';

/** Remember only the committed journal issued by this host under its live lease. */
export class SoundscaperDesktopCommittedPublication {
	#pending: Readonly<{ transactionId: string; lease: SoundscaperDesktopProjectLibraryLease }> | undefined;

	constructor(
		private readonly database: DatabaseSync,
		private readonly libraryRoot: string,
		private readonly now: () => number,
		private readonly onComplete: () => void,
	) {}

	record(transactionId: string, lease: SoundscaperDesktopProjectLibraryLease): void {
		this.#pending = { transactionId, lease };
	}

	async settleBeforeAdmission(plan: Readonly<SoundscaperDesktopProjectLibraryPublicationPlan>, signal?: AbortSignal,
		conditional?: SoundscaperDesktopConditionalPublication): Promise<void> {
		const pending = this.#pending;
		if (!pending || !sameSoundscaperDesktopProjectLibraryLease(pending.lease, plan.lease)) return;
		signal?.throwIfAborted();
		assertSoundscaperDesktopProjectLibraryPublicationLease(this.database, plan.lease, this.now());
		if (conditional) {
			if (!plan.expectedProject) return;
			assertSoundscaperDesktopFencedPublication(this.database, plan.bundle.project.projectId, conditional, plan.expectedProject.projectRevision);
		}
		if (this.database.prepare("SELECT 1 FROM metadata_journal WHERE state IN ('prepared', 'committed') LIMIT 1").get()) return;
		const publication = readSoundscaperDesktopProjectLibraryPendingPublication(this.database);
		if (publication?.state !== 'committed' || publication.transactionId !== pending.transactionId) return;
		await this.settle(publication, plan.lease);
	}

	async settle(publication: Readonly<SoundscaperDesktopProjectLibraryPersistedPublication>, lease: SoundscaperDesktopProjectLibraryLease,
		previous?: SoundscaperDesktopProjectLibraryPublicationSnapshots): Promise<void> {
		assertSoundscaperDesktopProjectLibraryPublicationLease(this.database, lease, this.now());
		await materializeSoundscaperDesktopProjectLibraryPublication(this.libraryRoot, publication.stages, { previous });
		settleSoundscaperDesktopProjectLibraryPublication(this.database, publication.transactionId, lease, this.now());
		if (this.#pending?.transactionId === publication.transactionId) this.#pending = undefined;
		this.onComplete();
	}
}
