/* SPDX-License-Identifier: AGPL-3.0-only */

import { raceAbortableRead } from '../../foundation/abort-race.ts';
import { sndfilePcmContainerMimeType, type SndfilePcmImport } from '../sndfile-pcm-input.ts';
import { createTemporaryFileSink } from '../storage/temporary-export-sink.ts';
import { openBrowserSndfileImport } from './browser-sndfile-import.ts';

export async function openFileSndfileImport(file: Blob, signal: AbortSignal, stageRanged = false): Promise<SndfilePcmImport | null> {
	if (typeof Worker !== 'function' || file.size < 12) return null;
	const header = await raceAbortableRead(() => file.slice(0, 12).arrayBuffer(), signal);
	const mimeType = sndfilePcmContainerMimeType(new Uint8Array(header), file.size);
	if (!mimeType) return null;
	const prototype: unknown = Object.getPrototypeOf(file);
	if (prototype === Blob.prototype || typeof File === 'function' && prototype === File.prototype) {
		return await openBrowserSndfileImport(file, mimeType, signal);
	}
	if (!stageRanged) return null;
	// Desktop range-backed files must be staged before structured cloning.
	const closed = 'The staged audio file has closed.';
	const sink = await createTemporaryFileSink('libsndfile-input.audio', {
		temporaryExportClosed: closed, largeStemsStorageRequired: closed, stemArchiveClosed: closed,
	});
	try {
		for (let offset = 0; offset < file.size; offset += 1024 ** 2) {
			const chunk = await raceAbortableRead(() => file.slice(offset, offset + 1024 ** 2).arrayBuffer(), signal);
			await sink.write(chunk);
		}
		const staged = await sink.close(mimeType);
		if (staged.size !== file.size) throw new Error('The staged libsndfile input size changed.');
		const decoded = await openBrowserSndfileImport(staged, mimeType, signal);
		if (decoded) {
			return { ...decoded, async dispose() { try { await decoded.dispose(); } finally { await sink.remove(); } } };
		}
		await sink.remove();
		return null;
	} catch (error) {
		await sink.abort();
		throw error;
	}
}
