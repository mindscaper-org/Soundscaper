/* SPDX-License-Identifier: AGPL-3.0-only */
import type { BrowserAudioEncodeStreamRequest } from './browser-audio-encode-stream-session.ts';
import { createNumericWorkerRequestBrokerBoundary } from './numeric-worker-request-broker-boundary.ts';
import { WorkerRequestBroker } from './worker-request-broker.ts';
import { LARGE_AUDIO_DURATION_SECONDS, LARGE_AUDIO_PCM_CHUNK_FRAMES } from './large-audio-policy.ts';
import { APE_MAXIMUM_OUTPUT_PACKET_BYTES } from './ape/ape-export-profile.ts';

export type AudioEncodeStreamRequest = Readonly<{ id: number; operation: 'open'; request: BrowserAudioEncodeStreamRequest }>
	| Readonly<{ id: number; operation: 'write'; bytes: Uint8Array<ArrayBuffer>; frames: number }>
	| Readonly<{ id: number; operation: 'finish' }>;
export type AudioEncodeStreamResponse = Readonly<{ id: number; status: 'ok'; bytes: ArrayBuffer; prefixPatch?: ArrayBuffer }>
	| Readonly<{ id: number; status: 'error'; message: string }>;
export interface AudioEncodeStreamWorkerPort {
	postMessage(message: AudioEncodeStreamRequest, transfer: Transferable[]): void;
	terminate(): void;
	addEventListener(type: 'message', listener: (event: MessageEvent<AudioEncodeStreamResponse>) => void): void;
	addEventListener(type: 'error' | 'messageerror', listener: (event: Event) => void): void;
}
export interface BrowserAudioEncodeStreamSession {
	write(bytes: Uint8Array, frames: number): Promise<Uint8Array<ArrayBuffer>>;
	finish(): Promise<Readonly<{ bytes: Uint8Array<ArrayBuffer>; prefixPatch: Uint8Array<ArrayBuffer> }>>;
	close(): void;
}

/** A worker owns one uninterrupted encoder; each write awaits its output before the next packet. */
export async function openBrowserAudioEncodeStreamSession(
	request: BrowserAudioEncodeStreamRequest,
	options: Readonly<{ signal?: AbortSignal; createWorker?: () => AudioEncodeStreamWorkerPort }> = {},
): Promise<BrowserAudioEncodeStreamSession> {
	const signal = options.signal;
	if (signal?.aborted) throw signal.reason ?? abortError();
	const { frameCount, sampleRate, channelCount } = request;
	const maximumPacketBytes = request.format === 'ape' ? APE_MAXIMUM_OUTPUT_PACKET_BYTES : 1024 ** 2;
	if (!Number.isSafeInteger(sampleRate) || sampleRate < 1 || !Number.isSafeInteger(channelCount) || channelCount < 1 || channelCount > 32
		|| !Number.isSafeInteger(frameCount) || frameCount < 1 || frameCount > sampleRate * LARGE_AUDIO_DURATION_SECONDS) {
		throw new RangeError('The incremental encoder stream geometry is invalid.');
	}
	const port = (options.createWorker ?? defaultWorker)();
	const requests = new WorkerRequestBroker();
	const numericRequests = createNumericWorkerRequestBrokerBoundary(requests);
	let nextId = 1;
	let closed = false;
	let busy = false;
	let pending: AudioEncodeStreamRequest | null = null;
	let framesWritten = 0;
	const onAbort = (): void => close(signal?.reason ?? abortError());
	signal?.addEventListener('abort', onAbort, { once: true });
	port.addEventListener('message', ({ data }) => {
		if (closed || pending === null) return;
		if (!isRecord(data) || typeof data.id !== 'number' || !Number.isSafeInteger(data.id)) {
			close(new Error('The incremental encoder returned malformed output.'));
			return;
		}
		if (data.id !== pending.id) {
			close(new Error('The incremental encoder returned an unexpected response id.'));
			return;
		}
		if (validSuccess(data, pending.operation, maximumPacketBytes)) {
			pending = null;
			numericRequests.resolve(data.id, data);
			return;
		}
		if (data.status === 'error' && typeof data.message === 'string') {
			close(new Error(data.message));
			return;
		}
		close(new Error('The incremental encoder returned malformed output.'));
	});
	const fail = (): void => close(new Error('The incremental audio encoder worker failed.'));
	port.addEventListener('error', fail); port.addEventListener('messageerror', fail);
	if (signal?.aborted) {
		const reason = signal.reason instanceof Error ? signal.reason : abortError();
		close(reason);
		throw reason;
	}
	try { await execute({ id: nextId++, operation: 'open', request }, []); }
	catch (error) { close(error); throw error; }
	return Object.freeze({
		async write(bytes: Uint8Array, frames: number) {
			if (!(bytes instanceof Uint8Array) || !Number.isSafeInteger(frames) || frames < 1 || frames > LARGE_AUDIO_PCM_CHUNK_FRAMES
				|| frames > frameCount - framesWritten || bytes.byteLength !== frames * channelCount * 4) {
				throw new RangeError('The streaming PCM packet geometry is invalid.');
			}
			const owned = Uint8Array.from(bytes);
			const response = await execute({ id: nextId++, operation: 'write', bytes: owned, frames }, [owned.buffer]);
			framesWritten += frames;
			return new Uint8Array(response.bytes);
		},
		async finish() {
			if (!closed && framesWritten !== frameCount) throw new RangeError('The incremental encoder frame count is incomplete.');
			const response = await execute({ id: nextId++, operation: 'finish' }, []);
			close(new Error('The incremental audio encoder session is closed.'));
			return Object.freeze({ bytes: new Uint8Array(response.bytes), prefixPatch: new Uint8Array(response.prefixPatch ?? new ArrayBuffer(0)) });
		},
		close: () => close(new Error('The incremental audio encoder session was closed.')),
	});
	async function execute(message: AudioEncodeStreamRequest, transfer: Transferable[]) {
		if (closed) throw new Error('The incremental audio encoder session is closed.');
		if (busy) throw new Error('Incremental audio encoder writes must be awaited in order.');
		if (signal?.aborted) throw signal.reason ?? abortError();
		busy = true;
		try {
			pending = message;
			try {
				return await numericRequests.request<Extract<AudioEncodeStreamResponse, { status: 'ok' }>>({
					id: message.id,
					post: () => port.postMessage(message, transfer),
				});
			} catch (error) {
				close(error);
				throw error;
			}
		} finally {
			pending = null;
			busy = false;
		}
	}
	function close(reason: unknown): void {
		if (closed) return;
		closed = true;
		signal?.removeEventListener('abort', onAbort);
		pending = null;
		requests.dispose(errorFrom(reason));
		try { port.terminate(); } catch { /* The initiating failure remains primary. */ }
	}
}

function validSuccess(data: AudioEncodeStreamResponse, operation: AudioEncodeStreamRequest['operation'], maximumPacketBytes: number): data is Extract<AudioEncodeStreamResponse, { status: 'ok' }> {
	if (data.status !== 'ok' || !(data.bytes instanceof ArrayBuffer) || data.bytes.byteLength > maximumPacketBytes) return false;
	if (operation === 'open' && data.bytes.byteLength !== 0) return false;
	return data.prefixPatch === undefined || (operation === 'finish' && data.prefixPatch instanceof ArrayBuffer && data.prefixPatch.byteLength <= 1024 ** 2);
}

function defaultWorker(): AudioEncodeStreamWorkerPort {
	return new Worker(new URL('./browser-audio-encode-stream-worker.ts', import.meta.url), {
		type: 'module', name: 'soundscaper-incremental-audio-encoder',
	}) as unknown as AudioEncodeStreamWorkerPort;
}
function abortError(): Error { return new DOMException('The incremental audio export was cancelled.', 'AbortError'); }

function errorFrom(reason: unknown): Error {
	return reason instanceof Error ? reason : new Error(String(reason));
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object';
}
