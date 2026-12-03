/* SPDX-License-Identifier: AGPL-3.0-only */

import { readPcmWorkerInput } from '../audio-import/pcm-worker-input.ts';
import type { PcmWorkerResponse } from '../audio-import/pcm-worker-session.ts';
import { MAX_REX_INPUT_BYTES, invalidRex } from './rex-container.ts';
import { openRexDecoder, type RexDecoder } from './rex-decoder.ts';

export type RexImportRequest = { type: 'open'; input: Blob | ArrayBuffer } | { type: 'read' };

const scope = globalThis as unknown as {
	addEventListener(type: 'message', listener: (event: MessageEvent<RexImportRequest>) => void): void;
	postMessage(message: PcmWorkerResponse, transfer: Transferable[]): void;
};
let decoder: RexDecoder | null = null;
let pending = false;

scope.addEventListener('message', ({ data }) => { void execute(data); });

async function execute(request: RexImportRequest): Promise<void> {
	if (pending) return;
	pending = true;
	try {
		if (request.type === 'open' && !decoder) {
			const { read, size } = readPcmWorkerInput(request.input);
			if (size > MAX_REX_INPUT_BYTES) throw invalidRex('exceeds the input size limit');
			const response = await fetch(new URL('./rex.wasm', import.meta.url));
			if (!response.ok) throw new Error('The built-in REX decoder could not be loaded.');
			decoder = await openRexDecoder(read(0, size), new Uint8Array(await response.arrayBuffer()));
			const { sampleRate, channelCount, frameCount, loop } = decoder;
			scope.postMessage({ type: 'opened', sampleRate, channelCount, frameCount, metadata: loop }, []);
		} else if (request.type === 'read' && decoder) {
			const pcm = decoder.read();
			if (pcm) scope.postMessage({ type: 'pcm', pcm }, [pcm.buffer]);
			else {
				decoder.close();
				decoder = null;
				scope.postMessage({ type: 'end' }, []);
			}
		} else throw new TypeError('The REX import worker received an invalid request.');
	} catch (error) {
		decoder?.close();
		decoder = null;
		scope.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) }, []);
	} finally { pending = false; }
}
