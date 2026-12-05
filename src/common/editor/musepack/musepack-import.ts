/* SPDX-License-Identifier: AGPL-3.0-only */

import { makePcmWorkerInput } from '../audio-import/pcm-worker-input.ts';
import { openPcmWorkerSession } from '../audio-import/pcm-worker-session.ts';
import type { StreamedAudioImportSession } from '../browser-streamed-audio-import.ts';
import { MUSEPACK_MIME_TYPE } from './musepack-profile.ts';

export type MusepackImportRequest = { type: 'open'; input: Blob | ArrayBuffer } | { type: 'read' };

export async function openMusepackImport(file: Blob, signal?: AbortSignal): Promise<StreamedAudioImportSession> {
	const input = await makePcmWorkerInput(file, signal);
	const request: MusepackImportRequest = { type: 'open', input };
	return openPcmWorkerSession(() => new Worker(new URL('./musepack-import-worker.ts', import.meta.url), { type: 'module' }),
		request, MUSEPACK_MIME_TYPE, { signal, transfer: input instanceof ArrayBuffer ? [input] : [] });
}
