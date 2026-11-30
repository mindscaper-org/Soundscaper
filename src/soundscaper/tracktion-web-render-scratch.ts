/* SPDX-License-Identifier: AGPL-3.0-only */

import { acquireTemporaryExportLease, openTemporaryExportDirectory, temporaryExportStorageName } from '../common/editor/storage/temporary-export-sink.ts';

export interface TracktionRenderScratch {
	readonly handle: FileSystemFileHandle;
	remove(): Promise<void>;
}

export async function openTracktionRenderScratch(): Promise<TracktionRenderScratch | null> {
	const directory = await openTemporaryExportDirectory().catch(() => null);
	if (!directory) return null;
	const name = temporaryExportStorageName('tracktion-render.wav');
	let release: (() => Promise<void>) | undefined;
	try {
		release = await acquireTemporaryExportLease(name);
		const handle = await directory.getFileHandle(name, { create: true });
		return { handle, remove };
	} catch {
		await remove();
		return null;
	}

	async function remove(): Promise<void> {
		try { await directory?.removeEntry(name); }
		catch { /* Storage recovery can remove a file held by a retiring worker. */ }
		finally { await release?.(); release = undefined; }
	}
}
