/* SPDX-License-Identifier: AGPL-3.0-only */

import { demuxVideoTiming } from '../video-timing-demux.ts';
import {
	LEGACY_VIDEO_EDITING_MIME, LEGACY_VIDEO_INPUT_LIMIT, LEGACY_VIDEO_OUTPUT_LIMIT, legacyVideoEditingName,
} from './legacy-video-format.ts';
import { createBundledVideoWorkerClient } from './wmv-worker-client.ts';

export async function createLegacyVideoEditingFile(file: File, signal: AbortSignal, pictureOnly: boolean): Promise<File> {
	signal.throwIfAborted();
	if (file.size < 1 || file.size > LEGACY_VIDEO_INPUT_LIMIT) {
		throw new RangeError('Legacy video import requires a file up to 32 MiB.');
	}
	const worker = createBundledVideoWorkerClient(AbortSignal.any([signal, AbortSignal.timeout(10 * 60 * 1000)]));
	try {
		const result = await worker.send({ type: 'ingest', source: file, pictureOnly });
		signal.throwIfAborted();
		if (result.type !== 'ingested' || !(result.editingCopy instanceof Blob)
			|| result.editingCopy.type !== LEGACY_VIDEO_EDITING_MIME || result.editingCopy.size < 1
			|| result.editingCopy.size > LEGACY_VIDEO_OUTPUT_LIMIT) {
			throw new Error('The legacy video worker returned an invalid editing copy.');
		}
		const timing = await demuxVideoTiming(result.editingCopy, { signal });
		if (timing.presentationTicks.length === 0) throw new Error('The editing copy contains no pictures.');
		return new File([result.editingCopy], legacyVideoEditingName(file.name), {
			type: LEGACY_VIDEO_EDITING_MIME, lastModified: file.lastModified,
		});
	} finally { worker.dispose(); }
}
