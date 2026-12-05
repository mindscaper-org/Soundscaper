/* SPDX-License-Identifier: AGPL-3.0-only */

import { registerFileBackedExport } from '../file-backed-audio-export.ts';
import { runOneShotWorkerTask } from '../one-shot-worker-task.ts';
import { acquireTemporaryExportLease, openTemporaryExportDirectory, temporaryExportStorageName } from '../storage/temporary-export-sink.ts';
import { SNDFILE_EXPORT_FORMATS, sndfileExportWord, type SndfileExportFormat } from '../sndfile-formats.ts';

const ALAC_STAGING_LIMIT_BYTES = 256 * 1024 ** 2;
const DELIVERY_CONTAINER_LIMITS: Readonly<Partial<Record<SndfileExportFormat, number>>> = {
	aifc: 0xffff_ffff, voc: 0xff_ffff, wavex: 0xffff_ffff, 'wav-legacy': 0xffff_ffff,
};

export interface SndfileTranscodeRequest {
	readonly input: Blob;
	readonly inputFormat?: Readonly<{ word: number; sampleRate: number; channelCount: number }>;
	readonly outputWord: number;
	readonly mimeType: string;
	readonly maximumBytes: number;
}

export interface SndfileTranscodedAudio extends Readonly<Record<string, unknown>> {
	readonly blob: Blob;
	readonly mimeType: string;
	readonly cleanup: () => Promise<void>;
}

export async function encodeSndfileDelivery(input: Blob, format: SndfileExportFormat, settings: Readonly<{
	sampleFormat?: unknown;
	byteOrder?: unknown;
}>, signal?: AbortSignal): Promise<SndfileTranscodedAudio> {
	const outputWord = sndfileExportWord(format, settings.sampleFormat, settings.byteOrder);
	// libsndfile retains Apple Lossless packets in the WASM filesystem while it builds the CAF packet table.
	if (format === 'caf' && String(settings.sampleFormat).startsWith('alac') && input.size > ALAC_STAGING_LIMIT_BYTES) {
		throw new RangeError('Apple Lossless CAF export supports up to 256 MiB of staged PCM.');
	}
	return await transcodeSndfile({ input,
		outputWord,
		mimeType: SNDFILE_EXPORT_FORMATS[format].mimeType,
		maximumBytes: Math.min(input.size * 4 + 128 * 1024, DELIVERY_CONTAINER_LIMITS[format] ?? Number.MAX_SAFE_INTEGER),
	}, signal);
}

export async function transcodeSndfile(request: SndfileTranscodeRequest, signal?: AbortSignal): Promise<SndfileTranscodedAudio> {
	signal?.throwIfAborted();
	let directory: FileSystemDirectoryHandle | null = null;
	let handle: FileSystemFileHandle | null = null;
	let releaseLease: (() => Promise<void>) | undefined;
	let retirement: Promise<void> | undefined;
	const storageName = temporaryExportStorageName('libsndfile.audio');
	const cleanup = () => retirement ??= (async () => {
		try { if (handle) await directory?.removeEntry(storageName); }
		finally { await releaseLease?.(); }
	})();
	try {
		try {
			directory = await openTemporaryExportDirectory();
			if (directory) {
				releaseLease = await acquireTemporaryExportLease(storageName);
				handle = await directory.getFileHandle(storageName, { create: true });
			}
		} catch { await cleanup(); }
		const output = await runOneShotWorkerTask<Blob | number>({ ...request, handle },
			() => new Worker(new URL('./sndfile-transcode-worker.ts', import.meta.url), { type: 'module', name: 'soundscaper-sndfile-encode' }), { signal });
		const file = typeof output === 'number' ? await handle?.getFile() : null;
		signal?.throwIfAborted();
		if (typeof output === 'number' && file?.size !== output) throw new Error('The staged libsndfile output size changed.');
		const blob = file ? registerFileBackedExport(file.slice(0, file.size, request.mimeType)) : output;
		if (!(blob instanceof Blob) || !blob.size || blob.size > request.maximumBytes) throw new Error('The libsndfile output is incomplete.');
		return { blob, mimeType: request.mimeType, cleanup };
	} catch (error) {
		const [retired] = await Promise.allSettled([cleanup()]);
		if (retired?.status === 'rejected' && !signal?.aborted) {
			throw new AggregateError([error, retired.reason], 'The libsndfile operation and cleanup failed.', { cause: error });
		}
		throw error;
	}
}
