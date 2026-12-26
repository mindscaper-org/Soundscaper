/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	assertSoundscaperDeliveryCurrentV1,
	SoundscaperDeliveryContractError,
	type SoundscaperDeliveryCurrentAuthorityV1,
	type SoundscaperDeliveryDescriptionV1,
} from '../src/common/editor/soundscaper-delivery-contract-v1.ts';
import type { DeliveryReport } from '../src/common/editor/delivery-report.ts';
import {
	sameDeliveryFileIdentity,
	SoundscaperDeliveryRootStore,
	syncSoundscaperRecoveredDelivery,
	type SoundscaperDeliveryRoot,
	type SoundscaperDeliveryFileInspection,
	type SoundscaperDeliveryWrite,
} from './soundscaper-delivery-root.ts';
import {
	SoundscaperDeliveryForeignFinalError, SoundscaperDeliveryStageOwnershipError,
	type SoundscaperDeliveryFilesystemAuthority, type SoundscaperDeliveryFilesystemFence,
} from './soundscaper-delivery-filesystem-authority.ts';
import { SoundscaperDeliveryQueueRepository } from './soundscaper-delivery-queue-repository.ts';
import { exactJournalArtifact, journalResult, resultFor } from './soundscaper-delivery-publication-receipt.ts';
import {
	type SoundscaperDeliveryCommittedReceipt,
	type SoundscaperDeliveryPublicationAttempt,
	type SoundscaperDeliveryQueueAttempt,
	type SoundscaperDeliveryStagingAttempt,
	type SoundscaperDeliverySummary,
} from './soundscaper-delivery-service-contract.ts';
import {
	soundscaperDeliveryDescription,
	soundscaperDeliverySummary,
} from './soundscaper-delivery-service-view.ts';

interface PublicationRuntime {
	readonly repository: SoundscaperDeliveryQueueRepository;
	readonly roots: SoundscaperDeliveryRootStore;
	readonly assertWriter: () => void;
	readonly fileFence: (operation: string) => void;
	readonly assertCurrent: (
		description: SoundscaperDeliveryDescriptionV1,
		authority: SoundscaperDeliveryCurrentAuthorityV1,
	) => Promise<void>;
	readonly filesystem: SoundscaperDeliveryFilesystemAuthority;
}

interface PublicationOperation<Row extends SoundscaperDeliveryStagingAttempt = SoundscaperDeliveryStagingAttempt> {
	readonly row: Row;
	readonly settled: Promise<void>;
	phase: 'preparing' | 'prepared' | 'retired' | 'settling';
}

interface PublicationRecovery {
	readonly row: SoundscaperDeliveryStagingAttempt;
	readonly root: SoundscaperDeliveryRoot;
	readonly assertCurrent: () => void;
	readonly fileFence: SoundscaperDeliveryFilesystemFence;
}

class SoundscaperDeliveryRecoveryRetiredError extends Error {}

export class SoundscaperDeliveryPublication {
	readonly #repository: SoundscaperDeliveryQueueRepository;
	readonly #roots: SoundscaperDeliveryRootStore;
	readonly #assertWriter: () => void;
	readonly #fileFence: (operation: string) => void;
	readonly #assertCurrent: PublicationRuntime['assertCurrent'];
	readonly #filesystem: SoundscaperDeliveryFilesystemAuthority;
	readonly #operations = new Map<string, PublicationOperation>();
	#closing = false;

	constructor(runtime: PublicationRuntime) {
		this.#repository = runtime.repository;
		this.#roots = runtime.roots;
		this.#assertWriter = runtime.assertWriter;
		this.#fileFence = runtime.fileFence;
		this.#assertCurrent = runtime.assertCurrent;
		this.#filesystem = runtime.filesystem;
	}

	complete(
		row: SoundscaperDeliveryPublicationAttempt,
		write: SoundscaperDeliveryWrite,
		report: DeliveryReport,
		authority: SoundscaperDeliveryCurrentAuthorityV1,
		revalidateAuthority: () => PromiseLike<SoundscaperDeliveryCurrentAuthorityV1> | SoundscaperDeliveryCurrentAuthorityV1,
	): Promise<SoundscaperDeliverySummary> {
		return this.#trackOperation(row, 'preparing', operation => this.#complete(operation, write, report, authority, revalidateAuthority));
	}

	async #trackOperation<Row extends SoundscaperDeliveryStagingAttempt, Result>(
		row: Row,
		phase: 'preparing' | 'settling',
		run: (operation: PublicationOperation<Row>) => Promise<Result>,
	): Promise<Result> {
		if (this.#closing || this.#operations.has(row.job_id)) {
			throw new Error('The Soundscaper delivery publication is already running or closing.');
		}
		let settle!: () => void;
		const settled = new Promise<void>(resolve => { settle = resolve; });
		const operation: PublicationOperation<Row> = { row, settled, phase };
		this.#operations.set(row.job_id, operation);
		try { return await run(operation); }
		finally {
			if (this.#operations.get(row.job_id) === operation) this.#operations.delete(row.job_id);
			settle();
		}
	}

	/** A true result means publication settled the attempt or kept its journal for recovery. */
	retire(row: SoundscaperDeliveryQueueAttempt, ownsWriter = true): Promise<boolean> | undefined {
		const operation = this.#operations.get(row.job_id);
		if (!operation) {
			if (!ownsWriter || !this.#repository.journal(row.job_id, 'exists')) return;
			const stage = this.#repository.currentStagingAttempt(row);
			if (!stage) return Promise.resolve(true);
			return this.#recoverAuthorized(stage, this.#roots.require(stage.destination_grant_id), true);
		}
		if (operation.row.claim_id !== row.claim_id) return;
		if (operation.phase === 'settling') return operation.settled.then(() => this.retire(row, ownsWriter) ?? true);
		if (operation.phase === 'prepared' && ownsWriter) {
			this.#assertActiveClaim(operation);
			this.#repository.retirePublication(operation.row);
		}
		operation.phase = 'retired';
		this.#operations.delete(row.job_id);
	}

	async close(ownsWriter: boolean): Promise<void> {
		this.#closing = true;
		await Promise.all([...this.#operations.values()].map(({ row }) => this.retire(row, ownsWriter)));
	}

	async #complete(
		operation: PublicationOperation<SoundscaperDeliveryPublicationAttempt>,
		write: SoundscaperDeliveryWrite,
		report: DeliveryReport,
		authority: SoundscaperDeliveryCurrentAuthorityV1,
		revalidateAuthority: () => PromiseLike<SoundscaperDeliveryCurrentAuthorityV1> | SoundscaperDeliveryCurrentAuthorityV1,
	): Promise<SoundscaperDeliverySummary> {
		const row = operation.row;
		sealedRow(row);
		const description = soundscaperDeliveryDescription(row, this.#repository);
		let root = this.#roots.require(description.destinationGrantId);
		try {
			const inspected = await write.inspectSealed();
			if (inspected.byteLength !== row.staged_byte_length
				|| inspected.sha256 !== row.staged_sha256 || !sameDeliveryFileIdentity(inspected, rowIdentity(row))) {
				throw new Error('The sealed Soundscaper delivery staging file changed before publication.');
			}
		} catch (error) {
			this.#assertActiveClaim(operation);
			await this.removeRecordedPartial(row, root, write).catch(() => undefined);
			this.#assertActiveClaim(operation);
			this.#repository.setState(row.job_id, 'failed', 'staging-tampered', true);
			throw error;
		}
		try { await this.#assertCurrent(description, authority); }
		catch (error) {
			const code = staleAuthorityFailureCode(error);
			if (!code) throw error;
			this.#assertActiveClaim(operation);
			await this.removeRecordedPartial(row, root, write);
			this.#assertActiveClaim(operation);
			this.#repository.setState(row.job_id, 'stale', code, true);
			throw error;
		}
		const result = resultFor(row, description, report);
		let rootCurrent = await this.#roots.revalidate(root);
		this.#assertActiveClaim(operation);
		let currentRoot = this.#roots.require(root.grantId);
		if (!rootCurrent && currentRoot.revokedAtMs === null && currentRoot.authorizedAtMs !== root.authorizedAtMs) {
			// The initial miss predates a live reauthorization of the sealed destination.
			root = currentRoot;
			rootCurrent = await this.#roots.revalidate(root);
			this.#assertActiveClaim(operation);
			currentRoot = this.#roots.require(root.grantId);
			if (!rootCurrent && currentRoot.revokedAtMs === null && currentRoot.authorizedAtMs !== root.authorizedAtMs) {
				throw new Error('The delivery destination authorization changed again during publication.');
			}
		}
		if (!rootCurrent || currentRoot.revokedAtMs !== null) {
			this.#repository.setState(row.job_id, 'needs-authorization', 'authorization-required');
			throw new Error('The delivery destination needs authorization before publication.');
		}
		const prepared = this.#repository.preparePublication(row, result);
		operation.phase = 'prepared';
		let authorityFailure: 'stale-plan' | 'stale-project' | null = null;
		let receipt: SoundscaperDeliveryCommittedReceipt | undefined;
		try {
			await write.publish(row.job_id, async () => {
				try {
					this.#assertActiveClaim(operation);
					await this.#assertCurrent(description, authority);
					this.#assertActiveClaim(operation);
					assertSoundscaperDeliveryCurrentV1(description, await revalidateAuthority());
				} catch (error) {
					authorityFailure = staleAuthorityFailureCode(error);
					throw error;
				}
			}, () => {
				this.#assertActiveClaim(operation);
				// Retirement must join the native result once the link request is in flight.
				operation.phase = 'settling';
			});
			this.#assertWriter();
			this.#repository.markPublished(row.job_id);
			this.#assertWriter();
			receipt = this.#repository.settleCompleted(row.job_id, result, prepared);
		} catch (error) {
			this.#assertActiveClaim(operation);
			operation.phase = 'settling';
			if (authorityFailure) {
				await this.removeRecordedPartial(row, root, write).catch(() => undefined);
				this.#repository.discardJournalAndSetState(row.job_id, 'stale', authorityFailure);
				throw error;
			}
			try { receipt = await this.#publicationFailure(operation, root, write); }
			catch (failure) { await write.abandon().catch(() => undefined); throw failure; }
			if (!receipt || this.#repository.stagingAttempt(row.job_id).state !== 'completed') throw error;
		}
		return soundscaperDeliverySummary(
			this.#repository.row(row.job_id), null, this.#repository.attemptReports(row.job_id), this.#repository, receipt,
		);
	}

	#assertActiveClaim({ row: expected, phase }: PublicationOperation): void {
		if (phase === 'retired') throw new Error('The Soundscaper delivery claim changed before publication.');
		this.#assertWriter();
		if (!this.#repository.matchesActivePublicationClaim(expected)) {
			throw new Error('The Soundscaper delivery claim changed before publication.');
		}
	}

	async recover(): Promise<void> {
		for (const { job_id } of this.#repository.journalJobs()) {
			const row = this.#repository.stagingAttempt(job_id);
			await this.#recoverPublication({
				row, root: this.#roots.require(row.destination_grant_id),
				assertCurrent: this.#assertWriter, fileFence: this.#fileFence,
			});
		}
		for (const row of this.#repository.runningAttempts()) await this.recoverInterrupted(row);
	}

	async reauthorizeAttempts(
		root: SoundscaperDeliveryRoot, removePartial: (row: SoundscaperDeliveryQueueAttempt) => Promise<boolean>,
	): Promise<void> {
		let firstFailure: { error: unknown } | undefined;
		for (const row of this.#repository.reauthorizationCandidates(root.grantId)) {
			try {
				if (await this.#recoverAuthorized(row, root)) continue;
				if (await removePartial(row)) this.#requeueAuthorized(row, root);
			} catch (error) {
				firstFailure ??= { error };
				try { this.#assertWriter(); } catch { break; }
			}
		}
		if (firstFailure) throw firstFailure.error;
	}

	/** A retained publication journal needs exact recovery before this job can render again. */
	async #recoverAuthorized(row: SoundscaperDeliveryStagingAttempt, root: SoundscaperDeliveryRoot, retireUnlinked = false): Promise<boolean> {
		if (!this.#repository.journal(row.job_id, 'exists')) return false;
		const previous = this.#operations.get(row.job_id);
		if (previous) await previous.settled;
		if (this.#closing || (previous && !this.#repository.journal(row.job_id, 'exists'))) return true;
		const assertRecoveryOwner = () => {
			const liveRow = this.#repository.currentStagingAttempt(row);
			if (!this.#isCurrentRootAuthorization(root, true)
				|| !liveRow || liveRow.destination_grant_id !== root.grantId || liveRow.staging_name !== row.staging_name
				|| liveRow.staging_recovery_token !== row.staging_recovery_token
				|| liveRow.staging_volume_identity !== row.staging_volume_identity || liveRow.staging_file_identity !== row.staging_file_identity) {
				throw new SoundscaperDeliveryRecoveryRetiredError();
			}
		};
		const recovery: PublicationRecovery = {
			row, root,
			assertCurrent: () => { this.#assertWriter(); assertRecoveryOwner(); },
			fileFence: operation => { this.#fileFence(operation); assertRecoveryOwner(); },
		};
		try {
			recovery.assertCurrent();
			return await this.#trackOperation(row, 'settling', () => this.#recoverPublication(recovery, retireUnlinked));
		} catch (error) {
			if (!(error instanceof SoundscaperDeliveryRecoveryRetiredError)) throw error;
		}
		return true;
	}

	async recoverInterrupted(row: SoundscaperDeliveryStagingAttempt): Promise<void> {
		const root = this.#roots.require(row.destination_grant_id);
		const validRoot = await this.#roots.revalidate(root);
		this.#assertWriter();
		if (!validRoot) {
			this.#repository.setState(row.job_id, 'needs-authorization', 'authorization-required');
			return;
		}
		try { await this.removeRecordedPartial(row, root); }
		catch (error) {
			this.#recordStageCleanupFailure(row.job_id, error);
			return;
		}
		this.#repository.setState(row.job_id, 'queued', null, true);
	}

	async settleRootRevocation(row: SoundscaperDeliveryQueueAttempt): Promise<void> {
		const root = this.#roots.require(row.destination_grant_id);
		if (root.revokedAtMs === null
			&& (row.state !== 'running' || !await this.removeCurrentPartial(row, root, undefined))) return;
		if (!this.#repository.matchesCurrentAttempt(row)) return;
		if (this.#roots.require(root.grantId).revokedAtMs !== null) {
			this.#repository.setState(row.job_id, 'needs-authorization', 'authorization-required');
		} else {
			this.#repository.setState(row.job_id, 'queued', null, true);
		}
	}

	#isCurrentRootAuthorization(root: SoundscaperDeliveryRoot, matchRevocation = false): boolean {
		const live = this.#roots.require(root.grantId);
		return live.revokedAtMs === (matchRevocation ? root.revokedAtMs : null) && live.authorizedAtMs === root.authorizedAtMs;
	}

	#requeueAuthorized(row: SoundscaperDeliveryQueueAttempt, root: SoundscaperDeliveryRoot): void {
		if (this.#isCurrentRootAuthorization(root) && this.#repository.matchesCurrentAttempt(row)) {
			this.#repository.setState(row.job_id, 'queued', null, true);
		}
	}

	async removeCurrentPartial(
		row: SoundscaperDeliveryQueueAttempt,
		root: SoundscaperDeliveryRoot | undefined,
		write: SoundscaperDeliveryWrite | undefined,
	): Promise<boolean> {
		const current = this.#repository.currentStagingAttempt(row);
		if (!current) return false;
		try {
			await this.removeRecordedPartial(current, root, write);
			return true;
		} catch (error) {
			if ((!root || this.#isCurrentRootAuthorization(root)) && this.#repository.matchesCurrentAttempt(row)) {
				this.#recordStageCleanupFailure(row.job_id, error);
			}
			return false;
		}
	}

	async removeRecordedPartial(
		row: SoundscaperDeliveryStagingAttempt,
		knownRoot?: SoundscaperDeliveryRoot,
		write?: SoundscaperDeliveryWrite,
		fileFence: SoundscaperDeliveryFilesystemFence = this.#fileFence,
	): Promise<void> {
		if (row.staging_name === null) return;
		const removed = write && !write.settled ? (await write.abort(), 'removed')
			: await this.#filesystem.removeRecovered(
				knownRoot ?? this.#roots.require(row.destination_grant_id),
				recoveryToken(row), rowRecoveryExpectation(row), fileFence,
			);
		if (removed === 'foreign') {
			throw new SoundscaperDeliveryStageOwnershipError('The recorded Soundscaper delivery staging leaf no longer belongs to its job.');
		}
	}

	#recordStageCleanupFailure(jobId: string, error: unknown): void {
		if (error instanceof SoundscaperDeliveryStageOwnershipError) this.#repository.setState(jobId, 'failed', 'staging-ownership-lost');
		else this.#repository.setState(jobId, 'needs-authorization', 'staging-cleanup-unavailable');
	}

	async #recoverPublication(recovery: PublicationRecovery, retireUnlinked = false): Promise<boolean> {
		const { row, root, assertCurrent, fileFence } = recovery;
		if (!await this.#revalidateRecoveryRoot(recovery)) return true;
		assertCurrent();
		const target = this.#repository.journal(row.job_id, 'final_name');
		if (!target) return true;
		let published: SoundscaperDeliveryFileInspection | 'conflict' | null;
		try { published = await this.#filesystem.inspectFinal(root, String(target.final_name), fileFence); }
		catch (error) {
			if (!await this.#revalidateRecoveryRoot(recovery)) return true;
			if (!(error instanceof SoundscaperDeliveryForeignFinalError)) {
				if (retireUnlinked) throw error;
				this.#repository.setState(row.job_id, 'needs-authorization', 'publication-inspection-unavailable');
				return true;
			}
			published = 'conflict';
		}
		assertCurrent();
		if (!published && retireUnlinked) {
			if (!await this.#revalidateRecoveryRoot(recovery)) return true;
			this.#repository.retirePublication(row, String(target.final_name));
			return false;
		}
		const journal = published ? this.#publicationReceipt(row.job_id, target.final_name) : null;
		const result = journal ? journalResult(journal) : null;
		if (published && published !== 'conflict' && journal && result && exactJournalArtifact(published, journal)
			&& sameDeliveryFileIdentity(published, rowIdentity(row))) {
			if (journal.phase === 'prepared') {
				try { await syncSoundscaperRecoveredDelivery(root, String(journal.final_name), published, fileFence); }
				catch (error) {
					if (await this.#revalidateRecoveryRoot(recovery)) {
						if (retireUnlinked) throw error;
						this.#repository.setState(row.job_id, 'needs-authorization', 'publication-sync-unavailable');
					}
					return true;
				}
				assertCurrent();
				this.#repository.markPublished(row.job_id);
			}
			if (!await this.#retireRecoveryStage(recovery, result.report)) return true;
			assertCurrent();
			this.#repository.settleCompleted(row.job_id, result);
			return true;
		}
		const report = result?.report ?? null;
		if (!await this.#retireRecoveryStage(recovery, report)) return true;
		assertCurrent();
		this.#repository.discardJournalAndSetState(
			row.job_id, published ? 'failed' : 'queued', published ? 'publication-conflict' : null, report,
		);
		return true;
	}

	async #revalidateRecoveryRoot({ row, root, assertCurrent }: Omit<PublicationRecovery, 'fileFence'>): Promise<boolean> {
		assertCurrent();
		const valid = await this.#roots.revalidate(root);
		assertCurrent();
		if (!valid) this.#repository.setState(row.job_id, 'needs-authorization', 'authorization-required');
		return valid;
	}

	async #retireRecoveryStage(
		recovery: PublicationRecovery,
		report: DeliveryReport | null = null,
	): Promise<boolean> {
		const { row, root, fileFence, assertCurrent } = recovery;
		assertCurrent();
		try { await this.removeRecordedPartial(row, root, undefined, fileFence); return true; }
		catch (error) {
			if (!await this.#revalidateRecoveryRoot(recovery)) return false;
			if (error instanceof SoundscaperDeliveryStageOwnershipError) {
				this.#repository.discardJournalAndSetState(
					row.job_id, 'failed', 'staging-ownership-lost', report,
				);
			} else {
				this.#repository.setState(row.job_id, 'needs-authorization', 'publication-cleanup-unavailable');
			}
			return false;
		}
	}

	async #publicationFailure(
		operation: PublicationOperation,
		root: SoundscaperDeliveryRoot,
		write: SoundscaperDeliveryWrite,
	): Promise<SoundscaperDeliveryCommittedReceipt | undefined> {
		const jobId = operation.row.job_id;
		const target = this.#repository.journal(jobId, 'final_name');
		if (!target) return;
		const published = await this.#filesystem.inspectFinal(root, String(target.final_name), this.#fileFence)
			.catch((error: unknown) => error instanceof SoundscaperDeliveryForeignFinalError ? null : { error });
		if (!published || 'error' in published) {
			const assertCurrent = () => this.#assertActiveClaim(operation);
			if (!await this.#revalidateRecoveryRoot({ row: operation.row, root, assertCurrent })) {
				await write.abandon();
				return undefined;
			}
			if (published) throw published.error;
		}
		const journal = this.#publicationReceipt(jobId, target.final_name);
		const row = this.#repository.stagingAttempt(jobId);
		const result = journalResult(journal);
		if (published && exactJournalArtifact(published, journal)
			&& sameDeliveryFileIdentity(published, rowIdentity(row))) {
			if (journal.phase === 'prepared') {
				await syncSoundscaperRecoveredDelivery(root, String(journal.final_name), published, this.#fileFence);
				this.#repository.markPublished(jobId);
			}
			await this.removeRecordedPartial(row, root, write);
			return this.#repository.settleCompleted(jobId, result);
		}
		await this.removeRecordedPartial(row, root, write).catch(() => undefined);
		this.#assertWriter();
		this.#repository.discardJournalAndSetState(
			jobId, 'failed', 'publication-conflict', result.report,
		);
		return undefined;
	}

	#publicationReceipt(jobId: string, finalName: unknown): Record<string, unknown> {
		const journal = this.#repository.journal(jobId);
		if (!journal || journal.final_name !== finalName) {
			throw new Error('The saved Soundscaper delivery publication changed during recovery.');
		}
		return journal;
	}
}

function staleAuthorityFailureCode(
	error: unknown,
): 'stale-plan' | 'stale-project' | null {
	return error instanceof SoundscaperDeliveryContractError
		&& (error.code === 'stale-plan' || error.code === 'stale-project') ? error.code : null;
}

function sealedRow(row: SoundscaperDeliveryPublicationAttempt): void {
	if (row.staging_name === null || row.final_name === null
		|| row.staging_volume_identity === null || row.staging_file_identity === null
		|| row.staging_recovery_token === null
		|| row.staged_byte_length === null || row.staged_sha256 === null) {
		throw new Error('The Soundscaper delivery claim has no sealed staged output.');
	}
}

function recoveryToken(row: SoundscaperDeliveryStagingAttempt): string {
	if (typeof row.staging_recovery_token !== 'string' || row.staging_recovery_token.length < 8) {
		throw new SoundscaperDeliveryStageOwnershipError('The recorded Soundscaper delivery stage has no native recovery authority.');
	}
	return row.staging_recovery_token;
}

function rowIdentity(row: SoundscaperDeliveryStagingAttempt): Readonly<{
	volumeIdentity: string; fileIdentity: string;
}> {
	if (row.staging_volume_identity === null || row.staging_file_identity === null) {
		throw new SoundscaperDeliveryStageOwnershipError('The recorded Soundscaper delivery staging file has no authenticated identity.');
	}
	return Object.freeze({
		volumeIdentity: row.staging_volume_identity,
		fileIdentity: row.staging_file_identity,
	});
}

function rowRecoveryExpectation(
	row: SoundscaperDeliveryStagingAttempt,
): ReturnType<typeof rowIdentity> | SoundscaperDeliveryFileInspection {
	const identity = rowIdentity(row);
	if (row.staged_byte_length === null && row.staged_sha256 === null) return identity;
	if (row.staged_byte_length === null || row.staged_sha256 === null) {
		throw new SoundscaperDeliveryStageOwnershipError('The recorded delivery stage has incomplete sealed recovery evidence.');
	}
	return Object.freeze({
		...identity, byteLength: row.staged_byte_length, sha256: row.staged_sha256,
	});
}
