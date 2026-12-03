/* SPDX-License-Identifier: AGPL-3.0-only */

import { openBundledVideoEncodeSession, type BundledVideoEncodeRequest, type BundledVideoEncodeSession } from './wmv-codec.ts';
import { transcodeLegacyVideo } from './legacy-video-codec.ts';
import { LEGACY_VIDEO_INPUT_LIMIT } from './legacy-video-format.ts';
import { WMV_PAYLOAD_BYTES } from './wmv-payload-evidence.ts';

export type BundledVideoWorkerRequest =
	| { type: 'open'; request: BundledVideoEncodeRequest }
	| { type: 'ingest'; source: Blob; pictureOnly: boolean }
	| { type: 'video' | 'audio'; input: Uint8Array<ArrayBuffer> }
	| { type: 'finish' };

export type BundledVideoWorkerResponse =
	| { type: 'opened' }
	| { type: 'ingested'; editingCopy: Blob }
	| { type: 'packet'; bytes: Uint8Array<ArrayBuffer>; input: Uint8Array<ArrayBuffer> }
	| { type: 'finished'; bytes: Uint8Array<ArrayBuffer>; prefix: Uint8Array<ArrayBuffer> }
	| { type: 'error'; message: string };

const scope = globalThis as unknown as {
	addEventListener(type: 'message', listener: (event: MessageEvent<BundledVideoWorkerRequest>) => void): void;
	postMessage(message: BundledVideoWorkerResponse, transfer: Transferable[]): void;
};
let session: BundledVideoEncodeSession | undefined;
let busy = false;

scope.addEventListener('message', ({ data }) => { void execute(data); });

async function execute(request: BundledVideoWorkerRequest): Promise<void> {
	if (busy) return;
	busy = true;
	try {
		if (request.type === 'open' && !session) {
			session = await openBundledVideoEncodeSession(request.request, loadPayload);
			scope.postMessage({ type: 'opened' }, []);
		} else if (request.type === 'ingest' && !session) {
			if (!(request.source instanceof Blob) || request.source.size < 1 || request.source.size > LEGACY_VIDEO_INPUT_LIMIT) {
				throw new RangeError('Legacy video import requires a file up to 32 MiB.');
			}
			const editingCopy = await transcodeLegacyVideo(new Uint8Array(await request.source.arrayBuffer()), loadPayload, request.pictureOnly);
			scope.postMessage({ type: 'ingested', editingCopy }, []);
		} else if (session && (request.type === 'video' || request.type === 'audio')) {
			const bytes = session[request.type](request.input);
			scope.postMessage({ type: 'packet', bytes, input: request.input }, [bytes.buffer, request.input.buffer]);
		} else if (session && request.type === 'finish') {
			const result = session.finish();
			session.close();
			session = undefined;
			scope.postMessage({ type: 'finished', ...result }, [result.bytes.buffer, result.prefix.buffer]);
		} else throw new Error('The WMV worker received an invalid request.');
	} catch (error) {
		session?.close();
		session = undefined;
		scope.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) }, []);
	} finally { busy = false; }
}

async function loadPayload(): Promise<Uint8Array> {
	const response = await fetch(new URL('./wmv.wasm', import.meta.url), { redirect: 'error' });
	if (!response.ok || !response.body) throw new Error('The WMV codec asset could not be loaded.');
	const bytes = new Uint8Array(WMV_PAYLOAD_BYTES);
	const reader = response.body.getReader();
	let offset = 0;
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			if (value.byteLength > bytes.byteLength - offset) throw new Error('The WMV codec asset exceeds its byte bound.');
			bytes.set(value, offset);
			offset += value.byteLength;
		}
	} finally {
		await reader.cancel();
	}
	if (offset !== bytes.byteLength) throw new Error('The WMV codec asset has an unexpected length.');
	return bytes;
}
