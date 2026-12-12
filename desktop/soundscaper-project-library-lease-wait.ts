/* SPDX-License-Identifier: AGPL-3.0-only */

import { retryDesktopDatabaseContention } from './desktop-database-contention.ts'

const CONTENDED_LEASE_MESSAGE = /^Soundscaper desktop baseline writer lease is busy$/u

export interface SoundscaperDesktopProjectLibraryLeaseWaitOptions {
	readonly waitMs: number
	readonly pollIntervalMs?: number
}

/** Wait for an expired or released writer fence without masking non-contention failures. */
export function acquireSoundscaperDesktopProjectLibraryLeaseWithWait<Lease>(
	acquire: () => Lease,
	options: SoundscaperDesktopProjectLibraryLeaseWaitOptions,
): Promise<Lease> {
	return retryDesktopDatabaseContention(acquire, { ...options, isWriterLeaseBusy })
}

/** Leave an unexpired writer to retry its next heartbeat after temporary SQLite contention. */
export function canDeferSoundscaperDesktopProjectLibraryLeaseRenewal(error: unknown, expiresAtMs: number): boolean {
	if (!(error instanceof Error) || Date.now() >= expiresAtMs) return false
	const { code, errcode } = error as { readonly code?: unknown; readonly errcode?: unknown }
	return code === 'ERR_SQLITE_ERROR' && typeof errcode === 'number' && Number.isSafeInteger(errcode)
		&& errcode >= 0 && [5, 6].includes(errcode & 0xff)
}

function isWriterLeaseBusy(error: unknown): error is Error {
	return error instanceof Error && CONTENDED_LEASE_MESSAGE.test(error.message)
}
