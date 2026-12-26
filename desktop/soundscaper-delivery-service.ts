/* SPDX-License-Identifier: AGPL-3.0-only */

import { randomBytes } from 'node:crypto';
import { chmod } from 'node:fs/promises';
import type { DatabaseSync } from 'node:sqlite';
import { retryDesktopDatabaseContention } from './desktop-database-contention.ts';
import { openLocalDesktopDatabase } from './desktop-database.ts';
import {
	assertSoundscaperDeliveryCurrentV1,
	sealSoundscaperDeliveryReportV1,
	SoundscaperDeliveryContractError,
	validateSoundscaperDeliveryDescriptionV1,
	type SoundscaperDeliveryCurrentAuthorityV1, type SoundscaperDeliveryDescriptionV1,
} from '../src/common/editor/soundscaper-delivery-contract-v1.ts';
import type { DeliveryReport } from '../src/common/editor/delivery-report.ts';
import { validateSoundscaperPersistentAudioDeliveryPlanV1 } from '../src/common/editor/soundscaper-persistent-delivery-plan-v1.ts';
import { deepFreezeExactRenderValue } from '../src/common/editor/unified-exact-render-plan-primitives.ts';
import {
	acquireSoundscaperDeliveryWriterLease,
	assertSoundscaperDeliveryWriterLease,
	initializeSoundscaperDeliveryDatabase,
	releaseSoundscaperDeliveryWriterLease,
	renewSoundscaperDeliveryWriterLease,
	SOUNDSCAPER_DELIVERY_LEASE_MS,
	type SoundscaperDeliveryWriterLease,
} from './soundscaper-delivery-database.ts';
import {
	SoundscaperDeliveryRootStore,
	type SoundscaperDeliveryWrite,
	type SoundscaperDeliveryRoot,
} from './soundscaper-delivery-root.ts';
import { SoundscaperDeliveryPublication } from './soundscaper-delivery-publication.ts';
import { SoundscaperDeliveryQueueRepository } from './soundscaper-delivery-queue-repository.ts';
import { SoundscaperDeliveryRootRevocation } from './soundscaper-delivery-root-revocation.ts';
import { SoundscaperDeliveryWriteAdmission, type SoundscaperDeliveryBeginWriteRequest } from './soundscaper-delivery-write-admission.ts';
import { canDeferSoundscaperWriterLeaseRenewal } from './soundscaper-writer-lease-contention.ts';
import {
	sameSoundscaperDeliveryProject as sameProject,
	admitSoundscaperDeliverySavedAdmission as savedAdmission,
	admitSoundscaperDeliveryBatchPlan as admitBatchPlan,
	soundscaperDeliveryFailureCode as safeFailureCode,
	soundscaperDeliveryId as id,
	soundscaperDeliveryNonNegativeInteger as nonNegativeInteger,
	soundscaperDeliveryPageLimit as boundedLimit,
	type SoundscaperDeliveryClaim,
	type SoundscaperDeliveryEvent,
	type SoundscaperDeliveryPersistedState,
	type SoundscaperDeliveryPublicationAttempt,
	type SoundscaperDeliveryQueueAttempt,
	type SoundscaperDeliverySavedAdmission,
	type SoundscaperDeliveryStartOptions as StartOptions,
	type SoundscaperDeliverySummary,
} from './soundscaper-delivery-service-contract.ts';
import {
	listSoundscaperDeliverySummaries,
	soundscaperDeliveryDescription,
	soundscaperDeliveryEnqueuedSummary,
	type SoundscaperDeliveryPageRequest,
} from './soundscaper-delivery-service-view.ts';
export type { SoundscaperDeliveryClaim, SoundscaperDeliveryEvent, SoundscaperDeliveryPersistedState,
	SoundscaperDeliverySummary, SoundscaperDeliveryVisibleState } from './soundscaper-delivery-service-contract.ts';
const TERMINAL = new Set<SoundscaperDeliveryPersistedState>(['completed', 'cancelled', 'failed', 'stale']);
const STARTUP_SQLITE_WAIT_MS = 1_000;

export class SoundscaperDeliveryService {
	readonly #database: DatabaseSync;
	readonly #now: () => number;
	readonly #beforeFileFence: (operation: string) => void;
	readonly #readProjectIdentity: StartOptions['readProjectIdentity'];
	readonly #repository: SoundscaperDeliveryQueueRepository;
	readonly #publication: SoundscaperDeliveryPublication;
	readonly #roots: SoundscaperDeliveryRootStore;
	readonly #revocation: SoundscaperDeliveryRootRevocation;
	readonly #writeAdmission: SoundscaperDeliveryWriteAdmission;
	readonly #writes = new Map<string, SoundscaperDeliveryWrite>();
	readonly #sealedWrites = new Map<string, SoundscaperDeliveryWrite>();
	readonly #abandoningWrites = new Map<string, Promise<void>>();
	#closed = false;
	#closing: Promise<void> | null = null;
	#fenced = false;
	#lease: SoundscaperDeliveryWriterLease;
	#renewTimer: ReturnType<typeof setInterval> | null = null;

	private constructor(
		database: DatabaseSync,
		lease: SoundscaperDeliveryWriterLease,
		options: StartOptions,
	) {
		this.#database = database;
		this.#lease = lease;
		this.#now = options.now ?? Date.now;
		this.#beforeFileFence = options.beforeFileFence ?? (() => undefined);
		this.#readProjectIdentity = options.readProjectIdentity;
		this.#roots = new SoundscaperDeliveryRootStore(database, options.observeRoot);
		this.#repository = new SoundscaperDeliveryQueueRepository(database, () => this.#lease, this.#now);
		this.#publication = new SoundscaperDeliveryPublication({
			repository: this.#repository,
			roots: this.#roots,
			assertWriter: () => this.#assertWriter(),
			fileFence: (operation) => this.#fileFence(operation),
			assertCurrent: async (description, authority) => {
				assertSoundscaperDeliveryCurrentV1(description, authority);
				await this.#assertSavedProject(description.projectIdentity);
			},
			filesystem: options.filesystem,
		});
		this.#revocation = new SoundscaperDeliveryRootRevocation({
			repository: this.#repository, roots: this.#roots, now: this.#now,
			abortRunningWrite: row => this.#abortRowWrite(row),
			settleAttempt: row => this.#publication.settleRootRevocation(row),
		});
		this.#writeAdmission = new SoundscaperDeliveryWriteAdmission({
			repository: this.#repository, roots: this.#roots, filesystem: options.filesystem,
			confirmFileSizeWarning: options.confirmFileSizeWarning,
			assertWriter: () => this.#assertWriter(),
			fileFence: operation => this.#fileFence(operation), makeStagingName: randomId,
			admit: write => { this.#writes.set(write.writeId, write); },
		});
	}

	static async start(options: StartOptions): Promise<SoundscaperDeliveryService> {
		if (!options || typeof options.databasePath !== 'string'
			|| typeof options.readProjectIdentity !== 'function' || !options.filesystem
			|| typeof options.filesystem.open !== 'function'
			|| typeof options.filesystem.removeRecovered !== 'function'
			|| typeof options.filesystem.inspectFinal !== 'function') {
			throw new TypeError('Soundscaper delivery startup requires a database and project authority.');
		}
		const database = openLocalDesktopDatabase(options.databasePath, { timeout: 100 });
		try {
			await chmod(options.databasePath, 0o600);
			const now = options.now ?? Date.now;
			const lease = await retryDesktopDatabaseContention(() => {
				initializeSoundscaperDeliveryDatabase(database);
				return acquireSoundscaperDeliveryWriterLease(database, {
					leaseId: randomId(),
					instanceId: options.instanceId ?? randomId(),
					processId: options.processId ?? process.pid,
					nowMs: now(),
				});
			}, { waitMs: STARTUP_SQLITE_WAIT_MS });
			const service = new SoundscaperDeliveryService(database, lease, options);
			service.#renewTimer = setInterval(() => { service.#renew(); }, SOUNDSCAPER_DELIVERY_LEASE_MS / 3);
			service.#renewTimer.unref?.();
			try { await service.#publication.recover(); }
			catch (error) {
				clearInterval(service.#renewTimer);
				try { releaseSoundscaperDeliveryWriterLease(database, service.#lease); }
				catch (cleanup) { throw new AggregateError([error, cleanup], 'Delivery recovery and lease release failed.', { cause: cleanup }); }
				throw error;
			}
			return service;
		} catch (error) {
			database.close();
			throw error;
		}
	}

	async authorizeRoot(path: unknown, assertOwnerCurrent?: () => void): Promise<Readonly<{ grantId: string }>> {
		this.#assertWriter('admission');
		const observation = await this.#roots.prepareAuthorization(path);
		this.#assertOpen('admission');
		const root = this.#repository.mutation('root-authorized', null, null, () => {
			assertOwnerCurrent?.();
			return this.#roots.authorize(observation, this.#now());
		});
		return Object.freeze({ grantId: root.grantId });
	}

	revokeRoot(grantId: string): Promise<boolean> {
		return this.#writeAdmission.trackRetirement(async () => {
			this.#assertWriter();
			return await this.#revocation.revoke(grantId);
		});
	}

	async reauthorizeRoot(grantId: string, path: unknown, assertOwnerCurrent?: () => void): Promise<Readonly<{ grantId: string }>> {
		this.#assertWriter('admission');
		const prepared = await this.#roots.prepareReauthorization(grantId, path);
		this.#assertOpen('admission');
		return await this.#writeAdmission.trackRetirement(async () => {
			const root = this.#repository.mutation('root-reauthorized', null, null, () => {
				assertOwnerCurrent?.();
				return this.#roots.reauthorize(prepared, this.#now());
			});
			await this.#publication.reauthorizeAttempts(root, row => this.#removePartial(row, root));
			return Object.freeze({ grantId: root.grantId });
		});
	}

	async enqueue(
		descriptionValue: unknown,
		batch: Readonly<{ batchId: string; member: Readonly<Record<string, unknown>> }> | null = null,
		admission?: SoundscaperDeliverySavedAdmission,
	): Promise<SoundscaperDeliverySummary> {
		const summaries = await this.enqueueBatch({
			items: [{ description: descriptionValue, batch }], admission,
		});
		return summaries[0]!;
	}

	async enqueueBatch(request: Readonly<{
		items: readonly Readonly<{
			description: unknown;
			batch: Readonly<{ batchId: string; member: Readonly<Record<string, unknown>> }> | null;
		}>[];
		admission?: SoundscaperDeliverySavedAdmission;
	}>, assertOwnerCurrent?: () => void): Promise<readonly SoundscaperDeliverySummary[]> {
		this.#assertOpen('admission');
		const admission = savedAdmission(request?.admission);
		if (!Array.isArray(request?.items) || request.items.length < 1 || request.items.length > 1_000) {
			throw new RangeError('A Soundscaper delivery batch must contain 1 through 1000 members.');
		}
		if (admission.planFingerprints.length !== request.items.length) {
			throw new Error('Persistent delivery admission must re-derive every member plan fingerprint.');
		}
		const items = request.items.map(({ description: value, batch }, index) => {
			const description = validateSoundscaperDeliveryDescriptionV1(value);
			const plan = validateSoundscaperPersistentAudioDeliveryPlanV1(JSON.parse(description.planPayload) as unknown);
			const currentAuthority = Object.freeze({
				projectIdentity: admission.projectIdentity,
				planFingerprint: admission.planFingerprints[index]!,
			});
			assertSoundscaperDeliveryCurrentV1(description, currentAuthority);
			if ((plan.batch === null) !== (batch === null)) {
				throw new Error('Persistent delivery batch authority and exact plan batch must match, including null.');
			}
			return { description, batch: batch ? admitBatchPlan(description.label, plan, batch) : null, jobId: randomId() };
		});
		await this.#assertSavedProject(items[0]!.description.projectIdentity);
		this.#assertOpen('admission');
		assertOwnerCurrent?.();
		if (items.some(({ description }) => !sameProject(
			description.projectIdentity, items[0]!.description.projectIdentity,
		))) throw new Error('One persistent delivery batch must belong to one exact project revision.');
		for (const grantId of new Set(items.map(({ description }) => description.destinationGrantId))) {
			if (this.#roots.require(grantId).revokedAtMs !== null) {
				throw new Error('The selected delivery root needs authorization.');
			}
		}
		this.#repository.insert(items);
		return Object.freeze(items.map(soundscaperDeliveryEnqueuedSummary));
	}

	list(request: SoundscaperDeliveryPageRequest = {}) {
		this.#assertOpen();
		return listSoundscaperDeliverySummaries(this.#repository, request);
	}

	events(request: Readonly<{ afterSequence?: number; limit?: number }> = {}): Readonly<{
		events: readonly SoundscaperDeliveryEvent[]; nextSequence: number; hasMore: boolean;
	}> {
		this.#assertOpen();
		const after = nonNegativeInteger(request.afterSequence ?? 0, 'event cursor');
		const limit = boundedLimit(request.limit ?? 100);
		const { rows: page, hasMore } = this.#repository.events(after, limit);
		return Object.freeze({
			events: page,
			nextSequence: page.at(-1)?.sequence ?? after,
			hasMore,
		});
	}

	async claimNext(
		authority: SoundscaperDeliveryCurrentAuthorityV1,
		expectedJobId?: string,
	): Promise<SoundscaperDeliveryClaim | null> {
		this.#assertWriter();
		if (this.#closing) return null;
		const project = await this.#assertSavedProject(authority?.projectIdentity,
			'The open project is not the exact committed Soundscaper project authority.');
		if (this.#closing || !this.#repository.canClaim()) return null;
		for (const row of this.#repository.claimCandidates(project.projectId, expectedJobId)) {
			const description = soundscaperDeliveryDescription(row, this.#repository);
			try { assertSoundscaperDeliveryCurrentV1(description, authority); }
			catch (error) {
				if (!(error instanceof SoundscaperDeliveryContractError)
					|| (error.code !== 'stale-plan' && error.code !== 'stale-project')) throw error;
				if (error.code === 'stale-plan' && expectedJobId === undefined) continue;
				this.#repository.setState(row.job_id, 'stale', error.code);
				continue;
			}
			const plan = deepFreezeExactRenderValue(JSON.parse(description.planPayload) as unknown);
			validateSoundscaperPersistentAudioDeliveryPlanV1(plan);
			const root = this.#roots.require(description.destinationGrantId);
			const validRoot = await this.#roots.revalidate(root);
			await this.#assertSavedProject(description.projectIdentity);
			if (this.#closing || !this.#repository.canClaim()) return null;
			const currentRoot = this.#roots.require(root.grantId);
			if (currentRoot.authorizedAtMs !== root.authorizedAtMs || currentRoot.revokedAtMs !== root.revokedAtMs) continue;
			if (!validRoot) {
				if (this.#repository.matchesCurrentAttempt(row)) {
					this.#repository.setState(row.job_id, 'needs-authorization', 'authorization-required');
				}
				continue;
			}
			const claimId = randomId();
			if (!this.#repository.claim(row.job_id, claimId)) continue;
			return Object.freeze({ jobId: row.job_id, claimId, description, plan });
		}
		return null;
	}

	/** Main-private opaque root lookup used only to re-open the directory picker for a job. */
	destinationGrantIdForJob(jobId: string): string {
		this.#assertWriter();
		return soundscaperDeliveryDescription(this.#repository.row(jobId)).destinationGrantId;
	}

	updateProgress(claimId: string, progress: number): void {
		const row = this.#claim(claimId, 'job-id');
		if (typeof progress !== 'number' || !Number.isFinite(progress) || progress < 0 || progress > 1) {
			throw new RangeError('Soundscaper delivery progress must be from zero through one.');
		}
		this.#repository.progress(row.job_id, progress);
	}

	beginWrite(request: SoundscaperDeliveryBeginWriteRequest): Promise<Readonly<{ writeId: string; chunkSize: number }>> {
		return this.#writeAdmission.begin(request);
	}

	async writeChunk(request: Readonly<{
		writeId: string; offset: number; bytes: Uint8Array;
	}>): Promise<Readonly<{ nextOffset: number }>> {
		const write = this.#write(request.writeId);
		this.#claim(write.claimId, 'job-id');
		try {
			const nextOffset = await write.write(request.offset, request.bytes);
			this.#assertWriter();
			return Object.freeze({ nextOffset });
		} catch (error) { await this.#abandonWrite(write); throw error; }
	}

	async patchFinalPrefix(request: Readonly<{
		writeId: string; bytes: Uint8Array;
	}>): Promise<Readonly<{ byteLength: number }>> {
		const write = this.#write(request.writeId);
		this.#claim(write.claimId, 'job-id');
		try {
			const byteLength = await write.patchFinalPrefix(request.bytes);
			this.#assertWriter();
			return Object.freeze({ byteLength });
		} catch (error) { await this.#abandonWrite(write); throw error; }
	}

	async finishWrite(writeId: string): Promise<Readonly<{ byteLength: number }>> {
		const write = this.#write(writeId);
		const row = this.#claim(write.claimId, 'job-id');
		try {
			const staged = await write.finish();
			this.#write(writeId);
			this.#claim(write.claimId, 'job-id');
			this.#repository.sealWrite(row.job_id, staged.byteLength, staged.sha256);
			this.#writes.delete(writeId);
			this.#sealedWrites.set(row.job_id, write);
			return Object.freeze({ byteLength: staged.byteLength });
		} catch (error) { await this.#abandonWrite(write); throw error; }
	}

	abortWrite(writeId: string): Promise<void> {
		return this.#writeAdmission.trackRetirement(async () => {
			const write = this.#write(writeId);
			this.#writes.delete(writeId);
			await write.abort();
			this.#repository.clearStaging(write.jobId, write.stagingName);
		});
	}

	async complete(request: Readonly<{
		claimId: string; report: DeliveryReport;
		currentAuthority: SoundscaperDeliveryCurrentAuthorityV1;
		revalidateAuthority: () => PromiseLike<SoundscaperDeliveryCurrentAuthorityV1> | SoundscaperDeliveryCurrentAuthorityV1;
	}>): Promise<SoundscaperDeliverySummary> {
		const row = this.#claim(request.claimId);
		const write = this.#sealedWrites.get(row.job_id);
		if (!write) throw new Error('The delivery claim has no live sealed native session.');
		try { return await this.#publication.complete(row, write, request.report, request.currentAuthority, request.revalidateAuthority); }
		finally { if (write.settled && this.#sealedWrites.get(row.job_id) === write) this.#sealedWrites.delete(row.job_id); }
	}
	async fail(claimId: string, failureCode = 'render-failed', reportValue: unknown = null): Promise<void> {
		const row = this.#claim(claimId, 'attempt');
		const report = reportValue === null ? null : sealSoundscaperDeliveryReportV1(reportValue);
		await this.#retireRow(row, () => this.#repository.settleFailed(row.job_id, safeFailureCode(failureCode), report));
	}
	/** Renderer loss is atomic restart, never a rendered failure. */
	async releaseClaim(claimId: string): Promise<void> {
		const row = this.#claim(claimId, 'attempt');
		await this.#retireRow(row, () => this.#repository.setState(row.job_id, 'queued', null, true));
	}

	pause(): void { this.#repository.setPaused(true); }
	resume(): void { this.#repository.setPaused(false); }

	async cancel(jobId: string): Promise<void> {
		const row = this.#repository.stagingAttempt(jobId);
		if (TERMINAL.has(row.state)) throw new Error('The delivery job is already settled.');
		if (row.state === 'queued' && row.staging_name === null) this.#repository.setState(jobId, 'cancelled', null);
		else await this.#retireRow(row, () => this.#repository.setState(jobId, 'cancelled', null));
	}

	retry(jobId: string): void {
		const row = this.#repository.stagingAttempt(jobId);
		if (row.state !== 'failed' && row.state !== 'cancelled') {
			throw new Error('Only a failed or cancelled delivery can be retried.');
		}
		this.#repository.setState(jobId, 'queued', null, true);
	}

	reorder(jobId: string, position: number): void {
		this.#repository.reorder(jobId, position);
	}

	close(): Promise<void> {
		if (this.#closed) return Promise.resolve();
		return this.#closing ??= Promise.resolve().then(() => this.#close());
	}

	async #close(): Promise<void> {
		await this.#writeAdmission.close();
		let ownsLease = !this.#fenced;
		if (ownsLease) {
			try { assertSoundscaperDeliveryWriterLease(this.#database, this.#lease, this.#now()); }
			catch { ownsLease = false; }
		}
		try {
			await this.#publication.close(ownsLease);
			for (const write of [...this.#writes.values()]) {
				if (ownsLease) await write.abort().catch(() => undefined);
				else await write.abandon().catch(() => undefined);
			}
			this.#writes.clear();
			for (const write of [...this.#sealedWrites.values()]) {
				if (ownsLease) await write.abort().catch(() => undefined);
				else await write.abandon().catch(() => undefined);
			}
			this.#sealedWrites.clear();
			await Promise.allSettled(this.#abandoningWrites.values());
			if (ownsLease) {
				for (const row of this.#repository.runningAttempts()) {
					if (!this.#repository.journal(row.job_id, 'exists')) await this.#publication.recoverInterrupted(row);
				}
			}
		} finally {
			if (this.#renewTimer) clearInterval(this.#renewTimer);
			this.#renewTimer = null;
			this.#closed = true;
			try { releaseSoundscaperDeliveryWriterLease(this.#database, this.#lease); }
			finally { this.#database.close(); }
		}
	}

	#retireRow(row: SoundscaperDeliveryQueueAttempt, settle: () => void): Promise<void> {
		return this.#writeAdmission.trackRetirement(async () => {
			if (!await this.#abortRowWrite(row) || !await this.#removePartial(row)) return;
			if (this.#repository.matchesCurrentAttempt(row)) settle();
		});
	}

	async #abortRowWrite(row: SoundscaperDeliveryQueueAttempt): Promise<boolean> {
		const publication = this.#publication.retire(row);
		if (publication) { await publication; return false; }
		const opening = this.#writeAdmission.retire(row.job_id);
		if (opening) {
			await opening;
			if (!this.#repository.matchesCurrentAttempt(row)) return false;
		}
		const abandoning = this.#abandoningWrites.get(row.job_id);
		if (abandoning) {
			await abandoning;
			if (!this.#repository.matchesCurrentAttempt(row)) return false;
		}
		const write = [...this.#writes.values()].find((candidate) => candidate.jobId === row.job_id)
			?? this.#sealedWrites.get(row.job_id);
		if (!write) return true;
		this.#writes.delete(write.writeId);
		this.#sealedWrites.delete(row.job_id);
		await write.abort();
		return true;
	}

	async #abandonWrite(write: SoundscaperDeliveryWrite): Promise<void> {
		if (!this.#writes.delete(write.writeId)) return;
		const closing = write.abandon();
		this.#abandoningWrites.set(write.jobId, closing);
		try { await closing; }
		finally { this.#abandoningWrites.delete(write.jobId); }
	}

	async #removePartial(row: SoundscaperDeliveryQueueAttempt, root?: SoundscaperDeliveryRoot): Promise<boolean> {
		const write = this.#sealedWrites.get(row.job_id);
		const removed = await this.#publication.removeCurrentPartial(row, root, write);
		if (removed && write?.settled && this.#sealedWrites.get(row.job_id) === write) this.#sealedWrites.delete(row.job_id);
		return removed;
	}

	async #assertSavedProject(project: SoundscaperDeliveryDescriptionV1['projectIdentity'], message?: string) {
		const persisted = await this.#readProjectIdentity(project?.projectId);
		this.#assertWriter();
		if (!project || !persisted || !sameProject(persisted, project)) throw new SoundscaperDeliveryContractError(
			'stale-project', message ?? 'The delivery project changed after its exact plan was authorized.',
		);
		return persisted;
	}

	#claim(claimId: unknown): SoundscaperDeliveryPublicationAttempt;
	#claim(claimId: unknown, projection: 'job-id'): Pick<SoundscaperDeliveryQueueAttempt, 'job_id'>;
	#claim(claimId: unknown, projection: 'attempt'): SoundscaperDeliveryQueueAttempt;
	#claim(claimId: unknown, projection?: 'job-id' | 'attempt'): Pick<SoundscaperDeliveryQueueAttempt, 'job_id'> {
		const row = projection === 'attempt'
			? this.#repository.requireRunningAttempt(claimId) : this.#repository.requireRunningClaim(claimId, projection);
		this.#assertWriter();
		return row;
	}

	#write(writeId: unknown): SoundscaperDeliveryWrite {
		const write = this.#writes.get(id(writeId, 'write'));
		if (!write) throw new Error('The Soundscaper delivery write is stale or unknown.');
		return write;
	}

	#assertOpen(mode?: 'admission'): void {
		if (this.#closed) throw new Error('The Soundscaper delivery service is closed.');
		if (mode === 'admission' && this.#closing) throw new Error('The Soundscaper delivery service is closing.');
	}

	#assertWriter(mode?: 'admission'): void {
		this.#assertOpen(mode);
		if (this.#fenced) throw new Error('The Soundscaper delivery writer is fenced.');
		assertSoundscaperDeliveryWriterLease(this.#database, this.#lease, this.#now());
	}

	#fileFence(operation: string): void {
		this.#beforeFileFence(operation);
		this.#assertWriter();
	}

	#renew(): void {
		if (this.#closed) return;
		try { this.#lease = renewSoundscaperDeliveryWriterLease(this.#database, this.#lease, this.#now()); }
		catch (error) {
			if (canDeferSoundscaperWriterLeaseRenewal(error, this.#lease.expiresAtMs, this.#now)) return;
			this.#fenced = true;
			if (this.#renewTimer) clearInterval(this.#renewTimer);
			this.#renewTimer = null;
		}
	}
}

function randomId(): string { return randomBytes(24).toString('hex'); }
