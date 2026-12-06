/* SPDX-License-Identifier: AGPL-3.0-only */

import { AUDIO_EDITOR_PCM_CHUNK_FRAMES } from '../pcm-chunks.js';
import type { SndfilePcmImport } from '../sndfile-pcm-input.ts';
import { WorkerRequestBroker } from '../worker-request-broker.ts';
import type { SndfileImportRequest, SndfileImportResponse } from './sndfile-import-protocol.ts';

interface SndfilePresentation {
	readonly sampleRate: number;
	readonly channelCount: number;
	readonly frameCount: number;
	readonly start: number;
	readonly length: number;
}

export async function openBrowserSndfileImport(file: Blob, mimeType: string, signal: AbortSignal,
	presentation?: SndfilePresentation,
): Promise<SndfilePcmImport | null> {
	signal.throwIfAborted();
	let worker: Worker;
	try { worker = new Worker(new URL('./sndfile-import-worker.ts', import.meta.url), { type: 'module', name: 'soundscaper-pcm-import' }); }
	catch { return null; }
	const requests = new WorkerRequestBroker();
	const dispose = async () => { close(); };
	const onAbort = () => { close(signal.reason); };
	const crash = () => { close(new Error('The libsndfile import worker failed.')); };
	const receive = ({ data }: MessageEvent<SndfileImportResponse>) => {
		if (!requests.resolve('pcm', data)) close(new Error('The libsndfile worker replied without a request.'));
	};
	worker.addEventListener('message', receive);
	worker.addEventListener('error', crash);
	worker.addEventListener('messageerror', crash);
	signal.addEventListener('abort', onAbort, { once: true });
	const request = (message: SndfileImportRequest, requestSignal = signal) => requests.request<SndfileImportResponse>({
		id: 'pcm', signal: requestSignal, post: () => { worker.postMessage(message); }, onTimeout: close,
	});
	let info: SndfileImportResponse;
	try { info = await request({ type: 'open', file }); }
	catch { close(); signal.throwIfAborted(); return null; }
	if (info?.type !== 'opened') {
		close();
		if (info?.type === 'declined' || info?.type === 'unavailable') return null;
		throw workerError(info);
	}
	const { sampleRate, channelCount, frameCount } = info;
	if (!Number.isSafeInteger(sampleRate) || sampleRate < 1 || !Number.isSafeInteger(channelCount) || channelCount < 1 || channelCount > 32
		|| !Number.isSafeInteger(frameCount) || frameCount < 1) {
		close();
		throw new RangeError('libsndfile returned invalid audio geometry.');
	}
	if (presentation && (sampleRate !== presentation.sampleRate || channelCount !== presentation.channelCount
		|| frameCount !== presentation.frameCount)) {
		close();
		throw new RangeError('The Apple Lossless decoder returned different source geometry.');
	}
	const start = presentation?.start ?? 0;
	const length = presentation?.length ?? frameCount;
	const end = start + length;
	let started = false;
	return Object.freeze({ sampleRate, channelCount, frameCount: length, mimeType, dispose,
		async stream(options) {
			if (started || requests.disposed) throw new Error('The libsndfile import stream is unavailable.');
			started = true;
			const streamSignal = options.signal ? AbortSignal.any([signal, options.signal]) : signal;
			try {
				if (!Number.isSafeInteger(options.chunkFrames) || options.chunkFrames < 1 || options.chunkFrames > AUDIO_EDITOR_PCM_CHUNK_FRAMES) {
					throw new RangeError('The libsndfile PCM packet frame count is outside its bound.');
				}
				for (let offset = 0; offset < end;) {
					streamSignal.throwIfAborted(); options.assertCurrent?.();
					const frames = Math.min(options.chunkFrames, (offset < start ? start : end) - offset);
					const response = await request({ type: 'read', frames }, streamSignal);
					if (response?.type !== 'pcm' || !Array.isArray(response.channels) || response.channels.length !== channelCount
						|| response.channels.some(plane => !(plane instanceof Float32Array) || plane.length !== frames)) throw workerError(response);
					streamSignal.throwIfAborted(); options.assertCurrent?.();
					if (offset >= start) await options.onChunk(response.channels);
					offset += frames;
				}
			} finally { close(); }
		},
	} satisfies SndfilePcmImport);

	function close(cause?: unknown): void {
		if (requests.disposed) return;
		requests.dispose(cause instanceof Error ? cause : undefined);
		signal.removeEventListener('abort', onAbort);
		worker.removeEventListener('error', crash);
		worker.removeEventListener('messageerror', crash);
		worker.removeEventListener('message', receive);
		worker.terminate();
	}
}

function workerError(response: SndfileImportResponse | undefined): Error {
	return new Error(response?.type === 'error' ? response.message : 'The libsndfile import worker returned an invalid packet.');
}
