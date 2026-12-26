/* SPDX-License-Identifier: AGPL-3.0-only */

/** Leave an unexpired writer to retry its next heartbeat after temporary SQLite contention. */
export function canDeferSoundscaperWriterLeaseRenewal(error: unknown, expiresAtMs: number, now: () => number = Date.now): boolean {
	if (!(error instanceof Error)) return false;
	const { code, errcode } = error as { readonly code?: unknown; readonly errcode?: unknown };
	return code === 'ERR_SQLITE_ERROR' && typeof errcode === 'number' && Number.isSafeInteger(errcode)
		&& errcode >= 0 && [5, 6].includes(errcode & 0xff) && now() < expiresAtMs;
}
