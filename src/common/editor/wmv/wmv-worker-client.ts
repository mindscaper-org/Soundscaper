/* SPDX-License-Identifier: AGPL-3.0-only */

import type { BundledVideoWorkerRequest, BundledVideoWorkerResponse } from './wmv-worker.ts';

export function createBundledVideoWorkerClient(signal: AbortSignal) {
	signal.throwIfAborted();
	const worker = new Worker(new URL('./wmv-worker.ts', import.meta.url), { type: 'module' });
	const stopped = new AbortController();
	let resolveResponse: ((response: BundledVideoWorkerResponse) => void) | null = null;
	const cancel = () => dispose(signal.reason);
	const crash = () => dispose(new Error('The WMV encoder worker failed.'));
	worker.addEventListener('message', ({ data }: MessageEvent<BundledVideoWorkerResponse>) => {
		const resolve = resolveResponse;
		resolveResponse = null;
		if (data.type === 'error') dispose(new Error(data.message));
		else resolve?.(data);
	});
	worker.addEventListener('error', crash);
	worker.addEventListener('messageerror', crash);
	signal.addEventListener('abort', cancel, { once: true });
	return Object.freeze({ send, dispose });

	function send(message: BundledVideoWorkerRequest): Promise<BundledVideoWorkerResponse> {
		return new Promise((resolve, reject) => {
			stopped.signal.throwIfAborted();
			if (resolveResponse) throw new Error('The WMV encoder worker is busy.');
			const failed = () => reject(stopped.signal.reason);
			stopped.signal.addEventListener('abort', failed, { once: true });
			resolveResponse = response => {
				stopped.signal.removeEventListener('abort', failed);
				resolve(response);
			};
			try { worker.postMessage(message, 'input' in message ? [message.input.buffer] : []); }
			catch (error) { dispose(error); }
		});
	}
	function dispose(reason?: unknown): void {
		if (stopped.signal.aborted) return;
		stopped.abort(reason);
		signal.removeEventListener('abort', cancel);
		resolveResponse = null;
		worker.terminate();
	}
}
