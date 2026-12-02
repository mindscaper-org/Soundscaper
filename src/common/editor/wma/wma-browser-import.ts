/* SPDX-License-Identifier: AGPL-3.0-only */

import type { BrowserContainerAudioSample } from '../browser-container-audio-decode.ts';
import type { StreamedAudioImportSession } from '../browser-streamed-audio-import.ts';
import { WMA_MIME_TYPE } from './wma-export-profile.ts';
import type { WmaImportRequest, WmaImportResponse } from './wma-import-worker.ts';

export async function openBrowserWmaImport(file: Blob, signal?: AbortSignal): Promise<StreamedAudioImportSession> {
	signal?.throwIfAborted();
	const worker = new Worker(new URL('./wma-import-worker.ts', import.meta.url), { type: 'module' });
	const failure = new AbortController();
	let resolveResponse: ((response: WmaImportResponse) => void) | null = null;
	let closed = false;
	const abort = () => dispose(signal?.reason ?? new DOMException('The WMA import was cancelled.', 'AbortError'));
	const crash = () => dispose(new Error('The WMA import worker failed.'));
	worker.addEventListener('message', ({ data }: MessageEvent<WmaImportResponse>) => {
		const resolve = resolveResponse;
		resolveResponse = null;
		if (data.type === 'error') dispose(new Error(data.message));
		else resolve?.(data);
	});
	worker.addEventListener('error', crash);
	worker.addEventListener('messageerror', crash);
	signal?.addEventListener('abort', abort, { once: true });
	try {
		const info = await request({ type: 'open', file });
		if (info.type !== 'opened') throw new Error('The WMA import worker returned invalid source information.');
		const { sampleRate, channelCount, durationSeconds } = info;
		return Object.freeze({
			sampleRate, channelCount, durationSeconds, timelineOrigin: 0, mimeType: WMA_MIME_TYPE,
			failureSignal: failure.signal,
			async *samples(): AsyncGenerator<BrowserContainerAudioSample> {
				let frameOffset = 0;
				for (;;) {
					const response = await request({ type: 'read' });
					if (response.type === 'end') break;
					if (response.type !== 'pcm' || !(response.pcm instanceof Float32Array)
						|| response.pcm.length === 0 || response.pcm.length % channelCount) {
						throw new Error('The WMA import worker returned invalid audio.');
					}
					const { pcm } = response;
					const frames = pcm.length / channelCount;
					yield {
						timestamp: frameOffset / sampleRate, duration: frames / sampleRate,
						sampleRate, numberOfChannels: channelCount, numberOfFrames: frames,
						copyTo(destination, options) {
							const offset = options.frameOffset ?? 0;
							const count = options.frameCount ?? frames;
							for (let index = 0; index < count; index++) {
								destination[index] = pcm[(offset + index) * channelCount + options.planeIndex]!;
							}
						},
						close() {},
					};
					frameOffset += frames;
				}
			},
			dispose,
		});
	} catch (error) { dispose(error); throw error; }

	function request(message: WmaImportRequest): Promise<WmaImportResponse> {
		return new Promise((resolve, reject) => {
			failure.signal.throwIfAborted();
			if (closed || resolveResponse) throw new Error('The WMA import session is closed or busy.');
			const failed = () => reject(failure.signal.reason);
			failure.signal.addEventListener('abort', failed, { once: true });
			resolveResponse = response => {
				failure.signal.removeEventListener('abort', failed);
				resolve(response);
			};
			try { worker.postMessage(message); }
			catch (error) { dispose(error); }
		});
	}
	function dispose(reason?: unknown): void {
		if (closed) return;
		closed = true;
		signal?.removeEventListener('abort', abort);
		if (reason !== undefined || resolveResponse) failure.abort(reason);
		resolveResponse = null;
		worker.terminate();
	}
}
