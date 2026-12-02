/* SPDX-License-Identifier: AGPL-3.0-only */

import { openWmaDecodeSession, type WmaDecodeSession } from './wma-codec.ts';
import { fetchWmaPayload } from './wma-browser-payload.ts';

export type WmaImportRequest = { type: 'open'; file: Blob } | { type: 'read' };
export type WmaImportResponse =
	| { type: 'opened'; sampleRate: number; channelCount: number; durationSeconds: number }
	| { type: 'pcm'; pcm: Float32Array<ArrayBuffer> }
	| { type: 'end' }
	| { type: 'error'; message: string };

const scope = globalThis as unknown as {
	addEventListener(type: 'message', listener: (event: MessageEvent<WmaImportRequest>) => void): void;
	postMessage(message: WmaImportResponse, transfer: Transferable[]): void;
};
let decoder: WmaDecodeSession | null = null;
let pending = false;
scope.addEventListener('message', ({ data }) => { void execute(data); });

async function execute(request: WmaImportRequest): Promise<void> {
	if (pending) return;
	pending = true;
	try {
		if (request.type === 'open' && request.file instanceof Blob && !decoder) {
			const Reader = (globalThis as typeof globalThis & {
				FileReaderSync: new () => { readAsArrayBuffer(blob: Blob): ArrayBuffer };
			}).FileReaderSync;
			const reader = new Reader();
			const file = request.file;
			const read = (offset: number, length: number) =>
				new Uint8Array(reader.readAsArrayBuffer(file.slice(offset, offset + length)));
			const payload = await fetchWmaPayload();
			const load = () => Promise.resolve(payload);
			const probe = await openWmaDecodeSession(file.size, read, load);
			let frameCount = 0;
			try {
				for (let block = probe.read(); block; block = probe.read()) frameCount += block.length / probe.channelCount;
			} finally { probe.close(); }
			if (frameCount === 0) throw new Error('The WMA file has no decoded samples.');
			decoder = await openWmaDecodeSession(file.size, read, load);
			scope.postMessage({ type: 'opened', sampleRate: decoder.sampleRate, channelCount: decoder.channelCount,
				durationSeconds: frameCount / decoder.sampleRate }, []);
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
