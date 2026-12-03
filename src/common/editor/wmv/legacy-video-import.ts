/* SPDX-License-Identifier: AGPL-3.0-only */

import { demuxVideoTiming } from '../video-timing-demux.ts';
import {
	LEGACY_VIDEO_EDITING_MIME, LEGACY_VIDEO_INPUT_LIMIT, legacyVideoEditingName,
} from './legacy-video-format.ts';
import { createBundledVideoWorkerClient } from './wmv-worker-client.ts';

export async function createLegacyVideoEditingFile(file: File, signal: AbortSignal, pictureOnly: boolean): Promise<File> {
	signal.throwIfAborted();
	if (file.size < 1 || file.size > LEGACY_VIDEO_INPUT_LIMIT) {
		throw new RangeError('Legacy video import requires a file up to 32 MiB.');
	}
	const worker = createBundledVideoWorkerClient(signal);
	const result = await worker.send({ type: 'ingest', source: file, pictureOnly }).finally(() => worker.dispose());
	signal.throwIfAborted();
	if (result.type !== 'ingested') throw new Error('The legacy video worker returned an invalid editing copy.');
	const timing = await demuxVideoTiming(result.editingCopy, { signal });
	signal.throwIfAborted();
	if (timing.presentationTicks.length === 0) throw new Error('The editing copy contains no pictures.');
	return new File([result.editingCopy], legacyVideoEditingName(file.name), {
		type: LEGACY_VIDEO_EDITING_MIME, lastModified: file.lastModified,
	});
}
