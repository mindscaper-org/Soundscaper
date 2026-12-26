/* SPDX-License-Identifier: AGPL-3.0-only */

import type { SoundscaperDeliveryQueueRepository } from './soundscaper-delivery-queue-repository.ts';
import type { SoundscaperDeliveryRoot, SoundscaperDeliveryRootStore } from './soundscaper-delivery-root.ts';
import type { SoundscaperDeliveryQueueAttempt } from './soundscaper-delivery-service-contract.ts';

interface RevocationRuntime {
	readonly repository: SoundscaperDeliveryQueueRepository;
	readonly roots: SoundscaperDeliveryRootStore;
	readonly now: () => number;
	readonly abortRunningWrite: (row: SoundscaperDeliveryQueueAttempt) => Promise<boolean>;
	readonly settleAttempt: (row: SoundscaperDeliveryQueueAttempt) => Promise<void>;
}

export class SoundscaperDeliveryRootRevocation {
	readonly #runtime: RevocationRuntime;
	readonly #pending = new Map<string, Promise<boolean>>();

	constructor(runtime: RevocationRuntime) { this.#runtime = runtime; }

	async revoke(grantId: string): Promise<boolean> {
		const root = this.#runtime.roots.read(grantId);
		if (!root) return false;
		const authorization = `${root.grantId}:${String(root.authorizedAtMs)}`;
		const pending = this.#pending.get(authorization);
		if (pending) {
			await pending;
			return false;
		}
		const operation = this.#revoke(root);
		this.#pending.set(authorization, operation);
		try { return await operation; }
		finally { this.#pending.delete(authorization); }
	}

	async #revoke(root: SoundscaperDeliveryRoot): Promise<boolean> {
		const { repository, roots, now, abortRunningWrite, settleAttempt } = this.#runtime;
		const changed = root.revokedAtMs === null && repository.mutation('root-revoked', null, null,
			() => roots.revoke(root.grantId, now()));
		const settling = repository.revocationCandidates(root.grantId).map(async row => {
			if (row.state === 'running' && !await abortRunningWrite(row)) return;
			await settleAttempt(row);
		});
		try { await Promise.all(settling); }
		catch (error) { await Promise.allSettled(settling); throw error; }
		return changed;
	}
}
