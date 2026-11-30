/* SPDX-License-Identifier: AGPL-3.0-only */

import type { TransferRuntime } from './transfer-session.ts';

export async function loadDesktopEditableCopyRuntime(): Promise<Pick<TransferRuntime, 'exportEditableCopy'>> {
	const { loadTransferRuntime } = await import('./transfer-archive-runtime.ts');
	return await loadTransferRuntime();
}
