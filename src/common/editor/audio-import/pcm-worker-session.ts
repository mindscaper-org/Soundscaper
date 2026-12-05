/* SPDX-License-Identifier: AGPL-3.0-only */
import type { BrowserContainerAudioSample } from '../browser-container-audio-decode.ts';
import type { StreamedAudioImportSession } from '../browser-streamed-audio-import.ts';
import { LARGE_AUDIO_DURATION_SECONDS, LARGE_AUDIO_PCM_CHUNK_FRAMES } from '../large-audio-policy.ts';

export type PcmWorkerResponse =
	| { type: 'opened'; sampleRate: number; channelCount: number; frameCount: number; metadata?: unknown }
	| { type: 'pcm'; pcm: Float32Array<ArrayBuffer> }
	| { type: 'end' }
	| { type: 'error'; message: string };

/** Pull one owned PCM block per request and retire the worker with its iterator. */
export async function openPcmWorkerSession(
	createWorker: () => Worker, open: object, mimeType: string,
	options: Readonly<{ signal?: AbortSignal; transfer?: Transferable[]; onMetadata?: (metadata: unknown) => void; onDispose?: () => void }> = {},
): Promise<StreamedAudioImportSession> {
	const { signal } = options;
	signal?.throwIfAborted();
	const worker = createWorker();
	const failure = new AbortController();
	let pending: Readonly<{ resolve: (response: PcmWorkerResponse) => void; reject: (error: unknown) => void }> | null = null;
	let closed = false, started = false;
	const abort = (): void => dispose(signal?.reason);
	const crash = (): void => dispose(new Error('The audio import worker failed.'));
	const receive = ({ data }: MessageEvent<PcmWorkerResponse>): void => {
		if (data?.type === 'error') { dispose(new Error(data.message)); return; }
		if (!pending) { dispose(new TypeError('The audio import worker replied without a request.')); return; }
		const request = pending;
		pending = null;
		request.resolve(data);
	};
	worker.addEventListener('message', receive);
	worker.addEventListener('error', crash);
	worker.addEventListener('messageerror', crash);
	signal?.addEventListener('abort', abort, { once: true });
	try {
		const info = await request(open, options.transfer);
		failure.signal.throwIfAborted();
		signal?.throwIfAborted();
		if (info?.type !== 'opened') throw new TypeError('The audio import worker returned invalid source information.');
		const { sampleRate, channelCount, frameCount } = info;
		if (!Number.isSafeInteger(sampleRate) || sampleRate < 8000 || sampleRate > 192_000
			|| !Number.isSafeInteger(channelCount) || channelCount < 1 || channelCount > 8
			|| !Number.isSafeInteger(frameCount) || frameCount < 1 || frameCount > sampleRate * LARGE_AUDIO_DURATION_SECONDS) {
			throw new RangeError('The audio import worker returned invalid source geometry.');
		}
		options.onMetadata?.(info.metadata);
		return Object.freeze({
			sampleRate, channelCount, durationSeconds: frameCount / sampleRate, timelineOrigin: 0, mimeType,
			failureSignal: failure.signal, dispose: () => dispose(),
			async *samples(): AsyncGenerator<BrowserContainerAudioSample> {
				failure.signal.throwIfAborted();
				if (started || closed) throw new Error('The audio import stream is closed or already in use.');
				started = true;
				let frameOffset = 0;
				try {
					for (;;) {
						const response = await request({ type: 'read' });
						failure.signal.throwIfAborted();
						if (response?.type === 'end' && frameOffset === frameCount) break;
						if (response?.type !== 'pcm' || !(response.pcm instanceof Float32Array)) throw invalidPcm();
						const { pcm } = response;
						const frames = pcm.length / channelCount;
						if (!Number.isSafeInteger(frames) || frames < 1 || frames > LARGE_AUDIO_PCM_CHUNK_FRAMES
							|| frames > frameCount - frameOffset || !pcm.every(Number.isFinite)) throw invalidPcm();
						yield pcmSample(pcm, frames, channelCount, sampleRate, frameOffset);
						frameOffset += frames;
					}
				} catch (error) { dispose(error); throw error; }
				finally { dispose(); }
			},
		});
	} catch (error) { dispose(error); throw error; }

	function request(message: object, transfer: Transferable[] = []): Promise<PcmWorkerResponse> {
		return new Promise((resolve, reject) => {
			signal?.throwIfAborted();
			failure.signal.throwIfAborted();
			if (closed || pending) throw new Error('The audio import stream is closed or busy.');
			pending = { resolve, reject };
			try { worker.postMessage(message, transfer); }
			catch (error) { dispose(error); }
		});
	}

	function dispose(error?: unknown): void {
		if (closed) return;
		closed = true;
		signal?.removeEventListener('abort', abort);
		worker.removeEventListener('message', receive);
		worker.removeEventListener('error', crash);
		worker.removeEventListener('messageerror', crash);
		if (error !== undefined || pending) failure.abort(error);
		pending?.reject(failure.signal.reason);
		pending = null;
		worker.terminate();
		options.onDispose?.();
	}
}

function pcmSample(pcm: Float32Array, frames: number, channels: number, sampleRate: number, frameOffset: number): BrowserContainerAudioSample {
	return {
		timestamp: frameOffset / sampleRate, duration: frames / sampleRate,
		sampleRate, numberOfChannels: channels, numberOfFrames: frames,
		copyTo(destination, { planeIndex, frameOffset: offset = 0, frameCount: count = frames - offset }) {
			if (!Number.isSafeInteger(planeIndex) || planeIndex < 0 || planeIndex >= channels
				|| !Number.isSafeInteger(offset) || offset < 0 || offset > frames
				|| !Number.isSafeInteger(count) || count < 0 || count > frames - offset || count > destination.length) {
				throw new RangeError('The requested PCM plane range is invalid.');
			}
			for (let index = 0; index < count; index++) destination[index] = pcm[(offset + index) * channels + planeIndex]!;
		},
		close() {},
	};
}

function invalidPcm(): Error { return new RangeError('The audio import worker returned invalid PCM.'); }
