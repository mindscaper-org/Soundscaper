/* SPDX-License-Identifier: AGPL-3.0-only */

import type { SoundscaperDeliveryFilesystemAuthority } from './soundscaper-delivery-filesystem-authority.ts';
import type { SoundscaperDeliveryQueueRepository } from './soundscaper-delivery-queue-repository.ts';
import { SoundscaperDeliveryWrite, type SoundscaperDeliveryRootStore } from './soundscaper-delivery-root.ts';
import type { SoundscaperDeliveryStartOptions } from './soundscaper-delivery-service-contract.ts';

export interface SoundscaperDeliveryBeginWriteRequest {
	readonly claimId: string;
	readonly fileName: string;
	readonly size?: number;
	readonly maximumSize?: number;
	readonly finalPrefixByteLength?: number;
}

interface WriteAdmissionRuntime {
	readonly repository: SoundscaperDeliveryQueueRepository;
	readonly roots: SoundscaperDeliveryRootStore;
	readonly filesystem: SoundscaperDeliveryFilesystemAuthority;
	readonly confirmFileSizeWarning: SoundscaperDeliveryStartOptions['confirmFileSizeWarning'];
	readonly assertWriter: () => void;
	readonly fileFence: (operation: string) => void;
	readonly makeStagingName: () => string;
	readonly admit: (write: SoundscaperDeliveryWrite) => void;
}

interface OpeningWrite {
	retired: boolean;
	readonly settled: Promise<void>;
}

/** Join retirement to a prepared native stage until its recovery identity is known. */
export class SoundscaperDeliveryWriteAdmission {
	readonly #runtime: WriteAdmissionRuntime;
	readonly #opening = new Map<string, OpeningWrite>();
	readonly #retiring = new Set<Promise<unknown>>();
	readonly #stageRetirements = new Map<string, Promise<void>>();
	#closed = false;

	constructor(runtime: WriteAdmissionRuntime) { this.#runtime = runtime; }

	async begin(request: SoundscaperDeliveryBeginWriteRequest): Promise<Readonly<{ writeId: string; chunkSize: number }>> {
		this.#assertOpen();
		const { roots, repository } = this.#runtime;
		let row = this.#claim(request.claimId);
		if (row.staging_name !== null) throw new Error('This delivery claim already owns a staging file.');
		let root = roots.require(row.destination_grant_id);
		let validRoot = await roots.revalidate(root);
		this.#assertOpen();
		row = this.#claim(request.claimId);
		let current = roots.require(root.grantId);
		if (!validRoot && current.revokedAtMs === null && current.authorizedAtMs !== root.authorizedAtMs) {
			// A failed observation from before reauthorization cannot demote the live claim.
			root = current;
			validRoot = await roots.revalidate(root);
			this.#assertOpen();
			row = this.#claim(request.claimId);
			current = roots.require(root.grantId);
		}
		if (row.staging_name !== null) throw new Error('This delivery claim already owns a staging file.');
		if (!validRoot && current.revokedAtMs === null && current.authorizedAtMs !== root.authorizedAtMs) {
			throw new Error('The delivery destination authorization changed again during staging admission.');
		}
		if (!validRoot || current.revokedAtMs !== null) {
			repository.setState(row.job_id, 'needs-authorization', 'authorization-required');
			throw new Error('The delivery destination needs authorization.');
		}
		const stagingName = this.#runtime.makeStagingName();
		let settle!: () => void;
		const opening: OpeningWrite = {
			retired: false, settled: new Promise<void>(resolve => { settle = resolve; }),
		};
		let clearPrepared = true;
		try {
			const write = await SoundscaperDeliveryWrite.open(this.#runtime.filesystem, root, {
				...request, jobId: row.job_id, stagingName,
				confirmFileSizeWarning: this.#runtime.confirmFileSizeWarning,
				assertFence: operation => {
					this.#runtime.fileFence(operation);
					if (operation === 'size-warning') this.#assertAdmissible(request.claimId, root.grantId);
				},
			}, () => {
				this.#assertAdmissible(request.claimId, root.grantId);
				repository.prepareWrite(row.job_id, stagingName, request.fileName);
				this.#opening.set(row.job_id, opening);
			});
			try {
				this.#runtime.assertWriter();
				// Record the native identity before retirement so interrupted cleanup can recover it.
				repository.authenticateWrite(row.job_id, write.volumeIdentity, write.fileIdentity, write.stagingRecoveryToken);
			} catch (error) {
				clearPrepared = false;
				try {
					this.#runtime.assertWriter();
					await write.abort();
					clearPrepared = true;
				} catch {
					// Keep the reservation when a stage could not be retired by its current writer.
					await write.abandon().catch(() => undefined);
				}
				throw error;
			}
			if (opening.retired) {
				clearPrepared = false;
				try { await write.abort(); }
				catch (error) {
					await write.abandon();
					throw error;
				}
				clearPrepared = true;
				throw new Error('The delivery stage was retired while opening.');
			}
			this.#runtime.admit(write);
			return Object.freeze({ writeId: write.writeId, chunkSize: 4 * 1024 * 1024 });
		} catch (error) {
			if (clearPrepared) this.#clearPrepared(row.job_id, stagingName);
			throw error;
		} finally {
			if (this.#opening.get(row.job_id) === opening) this.#opening.delete(row.job_id);
			settle();
		}
	}

	retire(jobId: string): Promise<void> | undefined {
		const opening = this.#opening.get(jobId);
		if (!opening) return this.#stageRetirements.get(jobId);
		opening.retired = true;
		return opening.settled;
	}

	async trackStageRetirement(jobId: string, run: () => Promise<void>): Promise<void> {
		const operation = Promise.resolve().then(run);
		this.#stageRetirements.set(jobId, operation);
		try { await operation; }
		finally { if (this.#stageRetirements.get(jobId) === operation) this.#stageRetirements.delete(jobId); }
	}

	async waitForStageRetirements(): Promise<void> {
		await Promise.allSettled(this.#stageRetirements.values());
	}

	async trackRetirement<T>(run: () => Promise<T>): Promise<T> {
		this.#assertOpen();
		const operation = run();
		this.#retiring.add(operation);
		try { return await operation; }
		finally { this.#retiring.delete(operation); }
	}

	async close(): Promise<void> {
		this.#closed = true;
		await Promise.all([...this.#opening.keys()].map(jobId => this.retire(jobId)));
		await Promise.allSettled(this.#retiring);
	}

	#assertAdmissible(claimId: string, grantId: string): void {
		this.#assertOpen();
		if (this.#claim(claimId).staging_name !== null) throw new Error('This delivery claim already owns a staging file.');
		if (this.#runtime.roots.require(grantId).revokedAtMs !== null) throw new Error('The delivery root is revoked.');
	}

	#claim(claimId: string) {
		const row = this.#runtime.repository.requireRunningAttempt(claimId);
		this.#runtime.assertWriter();
		return row;
	}

	#assertOpen(): void {
		if (this.#closed) throw new Error('The Soundscaper delivery service is closing.');
	}

	#clearPrepared(jobId: string, stagingName: string): void {
		try {
			this.#runtime.assertWriter();
			this.#runtime.repository.clearStaging(jobId, stagingName);
		} catch { /* The recorded stage remains available to current-writer recovery. */ }
	}
}
