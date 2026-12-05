/* SPDX-License-Identifier: AGPL-3.0-only */

import { raceAbortableRead } from '../../foundation/abort-race.ts';
import { LARGE_AUDIO_FILE_BYTES } from '../large-audio-policy.ts';
import { DESKTOP_LINKED_ORIGINAL_RANGE_MAXIMUM_BYTES } from '../storage/desktop-linked-original-range-reader.ts';
import { createTemporaryFileSink } from '../storage/temporary-export-sink.ts';
import type { TemporaryFileSink } from '../controller/export/temporary-export.ts';

type ApeStagingSink = Pick<TemporaryFileSink, 'persistent' | 'write' | 'close' | 'remove' | 'abort'>;

/** Copy a desktop range capability into a worker-cloneable disk-backed Blob. */
export async function stageSelectedApeAudio(file: Blob, signal?: AbortSignal,
	createSink: () => Promise<ApeStagingSink> = () => createTemporaryFileSink('ape-import.tmp', {
		temporaryExportClosed: 'Temporary file storage is closed.',
		largeStemsStorageRequired: 'Large files require temporary storage.',
		stemArchiveClosed: 'The archive is closed.',
	}),
): Promise<{ blob: Blob; remove(): Promise<void> }> {
	signal?.throwIfAborted();
	const { size } = file;
	if (size > LARGE_AUDIO_FILE_BYTES) throw new RangeError('The built-in audio decoder accepts up to 1 GB.');
	const sink = await createSink();
	try {
		if (!sink.persistent) throw new Error('Large Monkey’s Audio imports require temporary file storage.');
		for (let offset = 0; offset < size;) {
			const end = Math.min(size, offset + DESKTOP_LINKED_ORIGINAL_RANGE_MAXIMUM_BYTES);
			const chunk = await raceAbortableRead(() => file.slice(offset, end).arrayBuffer(), signal);
			if (chunk.byteLength !== end - offset) throw new RangeError('The selected audio source returned an incomplete read.');
			await sink.write(chunk);
			offset = end;
		}
		signal?.throwIfAborted();
		const blob = await sink.close('audio/ape');
		signal?.throwIfAborted();
		if (blob.size !== size) throw new RangeError('The staged audio does not match the selected file size.');
		let removal: Promise<void> | undefined;
		return { blob, remove: () => removal ??= sink.remove() };
	} catch (error) {
		await sink.abort();
		throw error;
	}
}
