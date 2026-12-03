/* SPDX-License-Identifier: AGPL-3.0-only */
import type { DedicatedAudioEncodeSession } from './dedicated-audio-encode-session.ts';
import { openBrowserAudioEncodeWorkerSession } from './browser-audio-encode-stream-session.ts';
import type { AudioEncodeStreamRequest } from './browser-audio-encode-stream-client.ts';
interface WorkerScope {
	addEventListener(type: 'message', listener: (event: MessageEvent<AudioEncodeStreamRequest>) => void): void;
	postMessage(message: unknown, transfer: Transferable[]): void;
}
const scope = globalThis as unknown as WorkerScope;
let session: DedicatedAudioEncodeSession | null = null;
let active = false;
let terminal = false;
scope.addEventListener('message', ({ data }) => {
	if (active) {
		scope.postMessage({ id: data?.id, status: 'error', message: 'The incremental audio encoder is busy.' }, []);
		return;
	}
	void execute(data);
});

async function execute(message: AudioEncodeStreamRequest): Promise<void> {
	const id = message?.id;
	active = true;
	try {
		if (!Number.isSafeInteger(id) || id < 1) throw new TypeError('The incremental encoder request ID is invalid.');
		if (terminal) throw new Error('The incremental audio encoder is closed.');
		let bytes = new Uint8Array(new ArrayBuffer(0));
		let prefixPatch: Uint8Array<ArrayBuffer> | undefined;
		if (message.operation === 'open') {
			if (session) throw new Error('The incremental encoder is already open.');
			session = await openBrowserAudioEncodeWorkerSession(message.request);
		} else if (message.operation === 'write' && session) {
			bytes = session.write(message.bytes, message.frames);
		} else if (message.operation === 'finish' && session) {
			({ bytes, prefixPatch } = session.finish());
			releaseSession();
		} else throw new Error('The incremental encoder is not open.');
		scope.postMessage({ id, status: 'ok', bytes: bytes.buffer,
			...(prefixPatch ? { prefixPatch: prefixPatch.buffer } : {}),
		}, [bytes.buffer, ...(prefixPatch ? [prefixPatch.buffer] : [])]);
	} catch (error) {
		try { releaseSession(); } catch { /* Preserve the operation error in the response. */ }
		scope.postMessage({ id, status: 'error', message: error instanceof Error ? error.message : String(error) }, []);
	} finally { active = false; }
}

function releaseSession(): void {
	terminal = true;
	const previous = session;
	session = null;
	previous?.close();
}
