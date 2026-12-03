/* SPDX-License-Identifier: AGPL-3.0-only */

import { makePcmWorkerInput } from '../audio-import/pcm-worker-input.ts';
import { openPcmWorkerSession } from '../audio-import/pcm-worker-session.ts';
import type { StreamedAudioImportSession } from '../browser-streamed-audio-import.ts';
import { WMA_MIME_TYPE } from './wma-export-profile.ts';
import type { WmaImportRequest } from './wma-import-worker.ts';

export async function openBrowserWmaImport(file: Blob, signal?: AbortSignal): Promise<StreamedAudioImportSession> {
	const input = await makePcmWorkerInput(file, signal);
	const request: WmaImportRequest = { type: 'open', input };
	return openPcmWorkerSession(() => new Worker(new URL('./wma-import-worker.ts', import.meta.url), { type: 'module' }),
		request, WMA_MIME_TYPE, { signal, transfer: input instanceof ArrayBuffer ? [input] : [] });
}
