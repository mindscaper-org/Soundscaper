/* SPDX-License-Identifier: AGPL-3.0-only */

import { openWmaDecodeSession } from './wma-codec.ts';
import { fetchWmaPayload } from './wma-browser-payload.ts';
import { prepareWmaImportDecoder } from './wma-import-decoder.ts';

import { readPcmWorkerInput } from '../audio-import/pcm-worker-input.ts';
import type { PcmWorkerResponse } from '../audio-import/pcm-worker-session.ts';

export type WmaImportRequest = { type: 'open'; input: Blob | ArrayBuffer } | { type: 'read' };

const scope = globalThis as unknown as {
	addEventListener(type: 'message', listener: (event: MessageEvent<WmaImportRequest>) => void): void;
	postMessage(message: PcmWorkerResponse, transfer: Transferable[]): void;
};
let decoder: Awaited<ReturnType<typeof prepareWmaImportDecoder>> | null = null;
let pending = false;
scope.addEventListener('message', ({ data }) => { void execute(data); });

async function execute(request: WmaImportRequest): Promise<void> {
	if (pending) return;
	pending = true;
	try {
		if (request.type === 'open' && !decoder) {
			const { read, size } = readPcmWorkerInput(request.input);
			const payload = await fetchWmaPayload();
			const load = () => Promise.resolve(payload);
			decoder = await prepareWmaImportDecoder(() => openWmaDecodeSession(size, read, load));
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
		} else throw new Error('The WMA import worker received an invalid request.');
	} catch (error) {
		decoder?.close();
		decoder = null;
		scope.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) }, []);
	} finally { pending = false; }
}
