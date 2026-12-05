/* SPDX-License-Identifier: AGPL-3.0-only */

import { readPcmWorkerInput } from '../audio-import/pcm-worker-input.ts';
import type { PcmWorkerResponse } from '../audio-import/pcm-worker-session.ts';
import type { MusepackImportRequest } from './musepack-import.ts';
import { createMusepackDecoder } from './musepack-runtime.ts';

const scope = globalThis as unknown as {
	addEventListener(type: 'message', listener: (event: MessageEvent<MusepackImportRequest>) => void): void;
	postMessage(message: PcmWorkerResponse, transfer: Transferable[]): void;
};
let decoder: Awaited<ReturnType<typeof createMusepackDecoder>> | null = null;
let pending = false;

scope.addEventListener('message', ({ data }) => { void execute(data); });

async function execute(request: MusepackImportRequest): Promise<void> {
	if (pending) return;
	pending = true;
	try {
		if (request.type === 'open' && !decoder) {
			const { size, read } = readPcmWorkerInput(request.input);
			decoder = await createMusepackDecoder(size, read);
			const { sampleRate, channelCount, frameCount } = decoder;
			scope.postMessage({ type: 'opened', sampleRate, channelCount, frameCount }, []);
		} else if (request.type === 'read' && decoder) {
			const pcm = decoder.read();
			if (pcm) scope.postMessage({ type: 'pcm', pcm }, [pcm.buffer]);
			else {
				decoder.close();
				decoder = null;
				scope.postMessage({ type: 'end' }, []);
			}
		} else throw new TypeError('The Musepack worker received an invalid request.');
	} catch (error) {
		decoder?.close();
		decoder = null;
		scope.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) }, []);
	} finally { pending = false; }
}
