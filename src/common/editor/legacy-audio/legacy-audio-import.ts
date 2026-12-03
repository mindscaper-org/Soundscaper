/* SPDX-License-Identifier: AGPL-3.0-only */
import { raceAbortableRead } from '../../foundation/abort-race.ts';
import { amrStorageFormat } from '../amr/amr-storage.ts';
import type { BrowserContainerAudioSample } from '../browser-container-audio-decode.ts';
import type { StreamedAudioImportSession } from '../browser-streamed-audio-import.ts';
import { LARGE_AUDIO_DURATION_SECONDS, LARGE_AUDIO_PCM_CHUNK_FRAMES } from '../large-audio-policy.ts';
import { LEGACY_AUDIO_COPIED_INPUT_BYTES, LEGACY_AUDIO_INPUT_BYTES } from './legacy-audio-codec.ts';
import type { LegacyAudioImportFormat } from './legacy-audio-profile.ts';
import type { LegacyAudioImportRequest, LegacyAudioImportResponse } from './legacy-audio-import-protocol.ts';

const MIME_TYPES: Readonly<Record<LegacyAudioImportFormat, string>> = Object.freeze({
	aac: 'audio/aac', amr: 'audio/amr', ac3: 'audio/ac3', eac3: 'audio/eac3', dts: 'audio/vnd.dts',
	mlp: 'audio/vnd.dolby.mlp', truehd: 'audio/vnd.dolby.mlp', 'mpeg-audio': 'audio/mpeg',
	'atrac-aea': 'audio/x-aea', 'atrac-wav': 'audio/wav', 'atrac-oma': 'audio/x-oma', aptx: 'audio/aptx', 'aptx-hd': 'audio/aptx-hd',
	g722: 'audio/g722', 'g723-1': 'audio/g723', g726: 'audio/g726-32', g726le: 'audio/aal2-g726-32', g729: 'audio/g729',
	'wma-pro': 'audio/x-ms-wma', 'voice-wav': 'audio/wav',
});

export async function openLegacyAudioImport(file: Blob, format: LegacyAudioImportFormat, signal?: AbortSignal): Promise<StreamedAudioImportSession> {
	signal?.throwIfAborted();
	if (file.size < 1 || file.size > LEGACY_AUDIO_INPUT_BYTES) throw new RangeError('The audio source exceeds the import size limit.');
	const input = await workerInput(file, signal);
	const mimeType = await detectedMimeType(format, input, signal);
	signal?.throwIfAborted();
	const worker = new Worker(new URL('./legacy-audio-import-worker.ts', import.meta.url), { type: 'module' });
	const failure = new AbortController();
	let pending: Readonly<{ resolve: (response: LegacyAudioImportResponse) => void; reject: (error: unknown) => void }> | null = null;
	let closed = false, started = false;
	const abort = (): void => dispose(signal?.reason);
	const crash = (): void => dispose(new Error('The audio import worker failed.'));
	worker.addEventListener('message', ({ data }: MessageEvent<LegacyAudioImportResponse>) => {
		if (data?.type === 'error') { dispose(new Error(data.message)); return; }
		const request = pending;
		pending = null;
		request?.resolve(data);
	});
	worker.addEventListener('error', crash);
	worker.addEventListener('messageerror', crash);
	signal?.addEventListener('abort', abort, { once: true });
	try {
		const info = await request({ type: 'open', input, format }, input instanceof ArrayBuffer ? [input] : []);
		if (info?.type !== 'opened') throw new TypeError('The audio import worker returned invalid source information.');
		const { sampleRate, channelCount, frameCount } = info;
		if (!Number.isSafeInteger(sampleRate) || sampleRate < 1 || sampleRate > 768_000
			|| !Number.isSafeInteger(channelCount) || channelCount < 1 || channelCount > 32
			|| !Number.isSafeInteger(frameCount) || frameCount < 1 || frameCount > sampleRate * LARGE_AUDIO_DURATION_SECONDS) {
			throw new RangeError('The audio import worker returned invalid source geometry.');
		}
		return Object.freeze({
			sampleRate, channelCount, durationSeconds: frameCount / sampleRate, timelineOrigin: 0, mimeType,
			failureSignal: failure.signal, dispose: () => dispose(),
			async *samples(): AsyncGenerator<BrowserContainerAudioSample> {
				if (started || closed) throw new Error('The audio import stream is closed or already in use.');
				started = true;
				let frameOffset = 0;
				for (;;) {
					const response = await request({ type: 'read' });
					if (response?.type === 'end' && frameOffset === frameCount) break;
					if (response?.type !== 'pcm' || !(response.pcm instanceof Float32Array)) throw invalidPcm();
					const { pcm } = response;
					const frames = pcm.length / channelCount;
					if (!Number.isSafeInteger(frames) || frames < 1 || frames > LARGE_AUDIO_PCM_CHUNK_FRAMES
						|| frames > frameCount - frameOffset) throw invalidPcm();
					yield {
						timestamp: frameOffset / sampleRate, duration: frames / sampleRate,
						sampleRate, numberOfChannels: channelCount, numberOfFrames: frames,
						copyTo(destination, options) {
							const offset = options.frameOffset ?? 0;
							const count = options.frameCount ?? frames - offset;
							for (let index = 0; index < count; index++) {
								destination[index] = pcm[(offset + index) * channelCount + options.planeIndex]!;
							}
						},
						close() {},
					};
					frameOffset += frames;
				}
			},
		});
	} catch (error) { dispose(error); throw error; }

	function request(message: LegacyAudioImportRequest, transfer: Transferable[] = []): Promise<LegacyAudioImportResponse> {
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
		if (error !== undefined || pending) failure.abort(error);
		pending?.reject(failure.signal.reason);
		pending = null;
		worker.terminate();
	}
}

async function workerInput(file: Blob, signal?: AbortSignal): Promise<Blob | ArrayBuffer> {
	const prototype: unknown = Object.getPrototypeOf(file);
	if (prototype === Blob.prototype || typeof File === 'function' && prototype === File.prototype) return file;
	// Desktop selections use custom range readers that cannot be cloned.
	if (file.size > LEGACY_AUDIO_COPIED_INPUT_BYTES) throw new RangeError('This audio source requires a bounded copy of at most 32 MiB.');
	const input = await raceAbortableRead(() => file.arrayBuffer(), signal);
	if (input.byteLength !== file.size) throw new RangeError('The selected audio source returned an incomplete read.');
	return input;
}

async function detectedMimeType(format: LegacyAudioImportFormat, input: Blob | ArrayBuffer, signal?: AbortSignal): Promise<string> {
	if (format !== 'amr') return MIME_TYPES[format];
	const header = input instanceof Blob
		? new Uint8Array(await raceAbortableRead(() => input.slice(0, 9).arrayBuffer(), signal))
		: new Uint8Array(input, 0, Math.min(input.byteLength, 9));
	return amrStorageFormat(header) === 'amr-wb' ? 'audio/amr-wb' : MIME_TYPES.amr;
}

function invalidPcm(): Error { return new RangeError('The audio import worker returned invalid PCM.'); }
