/* SPDX-License-Identifier: AGPL-3.0-only */

import createSndfileModule from './native/sndfile-codec.mjs';
import manifest from './source-manifest.json';
import { createSndfileWasmPcmDecoder, UnsupportedSndfilePcmError, type SndfileWasmPcmSession } from '../sndfile-wasm-pcm.ts';
import type { SndfileImportRequest, SndfileImportResponse } from './sndfile-import-protocol.ts';

const scope = globalThis as unknown as {
	FileReaderSync: new () => { readAsArrayBuffer(blob: Blob): ArrayBuffer };
	addEventListener(type: 'message', listener: (event: MessageEvent<SndfileImportRequest>) => void): void;
	postMessage(value: SndfileImportResponse, transfer: Transferable[]): void;
};
let session: SndfileWasmPcmSession | null = null;
let busy = false;

scope.addEventListener('message', ({ data }) => { void execute(data); });

async function execute(request: SndfileImportRequest): Promise<void> {
	if (busy) return;
	busy = true;
	try {
		if (request.type === 'open' && !session) {
			const decoder = await prepareDecoder();
			if (!decoder) { scope.postMessage({ type: 'unavailable' }, []); return; }
			session = decoder.open(request.file);
			scope.postMessage({ type: 'opened', ...session.geometry }, []);
		} else if (request.type === 'read' && session) {
			const channels = session.read(request.frames);
			if (!channels) throw new Error('The PCM source ended before the requested frame range.');
			scope.postMessage({ type: 'pcm', channels }, channels.map(channel => channel.buffer));
		} else throw new Error('The libsndfile import worker received an invalid request.');
	} catch (error) {
		session?.close();
		session = null;
		const reply: SndfileImportResponse = error instanceof UnsupportedSndfilePcmError ? { type: 'declined' }
			: { type: 'error', message: error instanceof Error ? error.message : String(error) };
		scope.postMessage(reply, []);
	} finally { busy = false; }
}

async function prepareDecoder(): Promise<Awaited<ReturnType<typeof createSndfileWasmPcmDecoder>> | null> {
	try {
		const reader = new scope.FileReaderSync();
		const url = new URL('./native/sndfile-codec.wasm', import.meta.url);
		const response = await fetch(url);
		if (!response.ok) return null;
		const bytes = new Uint8Array(await response.arrayBuffer());
		const pinned = manifest.files['sndfile-codec.wasm'];
		if (bytes.byteLength !== pinned.byteLength) return null;
		const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
		if (Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('') !== pinned.sha256) return null;
		return await createSndfileWasmPcmDecoder(options => createSndfileModule({ ...options, wasmBinary: bytes }),
			blob => reader.readAsArrayBuffer(blob));
	} catch { return null; }
}
