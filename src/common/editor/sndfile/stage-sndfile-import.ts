/* SPDX-License-Identifier: AGPL-3.0-only */

import { raceAbortableRead } from '../../foundation/abort-race.ts';
import type { SndfilePcmImport } from '../sndfile-pcm-input.ts';
import { createTemporaryFileSink } from '../storage/temporary-export-sink.ts';
import type { AlacPacketRange } from './alac-packets.ts';

/** Desktop range-backed files must be staged before structured cloning. */
export async function openStagedSndfileImport(file: Blob, mimeType: string, signal: AbortSignal,
	open: (blob: Blob) => Promise<SndfilePcmImport | null>,
	ranges: readonly AlacPacketRange[] = [{ start: 0, end: file.size }], prefix?: Uint8Array,
): Promise<SndfilePcmImport | null> {
	const closed = 'The staged audio file has closed.';
	const sink = await createTemporaryFileSink('libsndfile-input.audio', {
		temporaryExportClosed: closed, largeStemsStorageRequired: closed, stemArchiveClosed: closed,
	});
	try {
		if (prefix) await sink.write(prefix);
		let size = prefix?.byteLength ?? 0;
		for (const { start, end } of ranges) {
			for (let offset = start; offset < end;) {
				const limit = Math.min(end, offset + 1024 ** 2);
				const chunk = await raceAbortableRead(() => file.slice(offset, limit).arrayBuffer(), signal);
				if (chunk.byteLength !== limit - offset) throw new Error('The staged libsndfile input range changed.');
				await sink.write(chunk);
				offset = limit;
			}
			size += end - start;
		}
		const staged = await sink.close(mimeType);
		if (staged.size !== size) throw new Error('The staged libsndfile input size changed.');
		const decoded = await open(staged);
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
