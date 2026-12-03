/* SPDX-License-Identifier: AGPL-3.0-only */

import type { BundledVideoWorkerRequest, BundledVideoWorkerResponse } from './wmv-worker.ts';
import { MAXIMUM_LEGACY_VIDEO_PREFIX_BYTES, WMV_MAXIMUM_OUTPUT_PACKET_BYTES } from './wmv-profile.ts';
import { LEGACY_VIDEO_EDITING_MIME, LEGACY_VIDEO_OUTPUT_LIMIT } from './legacy-video-format.ts';

export interface BundledVideoWorkerPort extends Pick<EventTarget, 'addEventListener' | 'removeEventListener'> {
	postMessage(message: unknown, transfer: Transferable[]): void;
	terminate(): void;
}

interface BundledVideoWorkerClientOptions {
	readonly spawn?: () => BundledVideoWorkerPort;
	readonly requestTimeoutMs?: number;
}

type Pending = Readonly<{
	id: number;
	operation: BundledVideoWorkerRequest['type'];
	inputLength: number;
	resolve(response: BundledVideoWorkerResponse): void;
	reject(reason: unknown): void;
	timeout: ReturnType<typeof setTimeout>;
}>;

export function createBundledVideoWorkerClient(signal: AbortSignal, options: BundledVideoWorkerClientOptions = {}) {
	signal.throwIfAborted();
	const worker = options.spawn?.() ?? new Worker(new URL('./wmv-worker.ts', import.meta.url), { type: 'module' });
	const stopped = new AbortController();
	let pending: Pending | null = null;
	let id = 0;
	const cancel = () => dispose(signal.reason);
	const crash = () => dispose(new Error('The bundled video worker failed.'));
	worker.addEventListener('message', receive);
	worker.addEventListener('error', crash);
	worker.addEventListener('messageerror', crash);
	signal.addEventListener('abort', cancel, { once: true });
	if (signal.aborted) cancel();
	return Object.freeze({ send, dispose });

	function send(message: BundledVideoWorkerRequest): Promise<BundledVideoWorkerResponse> {
		return new Promise((resolve, reject) => {
			stopped.signal.throwIfAborted();
			if (pending) throw new Error('The bundled video worker is busy.');
			const extent = 'input' in message ? message.input.byteLength : 0;
			const timeout = setTimeout(() => dispose(new DOMException('The bundled video worker exceeded its deadline.', 'TimeoutError')),
				options.requestTimeoutMs ?? (message.type === 'ingest' ? 600_000 : 60_000));
			pending = { id: ++id, operation: message.type, inputLength: extent, resolve, reject, timeout };
			try {
				const outbound = 'input' in message && !exactAllocation(message.input) ? { ...message, input: message.input.slice() } : message;
				worker.postMessage({ id, request: outbound }, 'input' in outbound ? [outbound.input.buffer] : []);
			} catch (error) { dispose(error); }
		});
	}

	function receive(event: Event): void {
		const envelope = event instanceof MessageEvent ? record(event.data) : null;
		const active = pending;
		const response = envelope?.result;
		if (!active || envelope?.id !== active.id || !validResponse(response, active)) {
			dispose(new Error('The bundled video worker returned an invalid response.'));
			return;
		}
		if (response.type === 'error') {
			dispose(new Error(response.message));
			return;
		}
		pending = null;
		clearTimeout(active.timeout);
		active.resolve(response);
	}

	function dispose(reason?: unknown): void {
		if (stopped.signal.aborted) return;
		stopped.abort(reason);
		signal.removeEventListener('abort', cancel);
		worker.removeEventListener('message', receive);
		worker.removeEventListener('error', crash);
		worker.removeEventListener('messageerror', crash);
		const active = pending;
		pending = null;
		if (active) {
			clearTimeout(active.timeout);
			active.reject(stopped.signal.reason);
		}
		worker.terminate();
	}
}

function validResponse(value: unknown, pending: Pending): value is BundledVideoWorkerResponse {
	const response = record(value);
	if (!response) return false;
	if (response.type === 'error') return typeof response.message === 'string';
	switch (pending.operation) {
		case 'open': return response.type === 'opened';
		case 'ingest': return response.type === 'ingested' && response.editingCopy instanceof Blob
			&& response.editingCopy.type === LEGACY_VIDEO_EDITING_MIME && response.editingCopy.size > 0
			&& response.editingCopy.size <= LEGACY_VIDEO_OUTPUT_LIMIT;
		case 'video': return response.type === 'video-packet' && boundedBytes(response.bytes, WMV_MAXIMUM_OUTPUT_PACKET_BYTES)
			&& boundedBytes(response.input, pending.inputLength) && response.input.byteLength === pending.inputLength;
		case 'audio': return response.type === 'audio-packet' && boundedBytes(response.bytes, WMV_MAXIMUM_OUTPUT_PACKET_BYTES);
		case 'finish': return response.type === 'finished' && boundedBytes(response.bytes, WMV_MAXIMUM_OUTPUT_PACKET_BYTES)
			&& boundedBytes(response.prefix, MAXIMUM_LEGACY_VIDEO_PREFIX_BYTES);
	}
}

function record(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === 'object' ? value as Record<string, unknown> : null;
}

function exactAllocation(value: Uint8Array): boolean {
	return value.buffer instanceof ArrayBuffer && value.byteOffset === 0 && value.byteLength === value.buffer.byteLength;
}

function boundedBytes(value: unknown, maximum: number): value is Uint8Array<ArrayBuffer> {
	return value instanceof Uint8Array && exactAllocation(value) && value.byteLength <= maximum;
}
