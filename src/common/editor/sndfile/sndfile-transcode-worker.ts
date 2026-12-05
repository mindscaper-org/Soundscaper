/* SPDX-License-Identifier: AGPL-3.0-only */

import { reorderAlacPcmWords } from './alac-channel-order.ts';
import createSndfileModule from './native/sndfile-codec.mjs';
import type { SndfileTranscodeRequest } from './sndfile-transcode.ts';
import { verifiedSndfileWasm } from './verified-sndfile-wasm.ts';

const PAGE_BYTES = 1024 ** 2;
const MEMORY_OUTPUT_BYTES = 256 * PAGE_BYTES;

interface Job extends SndfileTranscodeRequest {
	readonly requestId: string;
	readonly handle: (FileSystemFileHandle & { createSyncAccessHandle?: () => Promise<SyncOutput> }) | null;
}

interface SyncOutput {
	write(bytes: Uint8Array, options: { at: number }): number;
	flush(): void;
	close(): void;
}

const scope = globalThis as unknown as {
	FileReaderSync: new () => { readAsArrayBuffer(blob: Blob): ArrayBuffer };
	addEventListener(type: 'message', listener: (event: MessageEvent<Job>) => void): void;
	postMessage(message: unknown): void;
};

scope.addEventListener('message', ({ data }) => { void respond(data); });

async function respond(job: Job): Promise<void> {
	try {
		scope.postMessage({ requestId: job.requestId, type: 'result', result: await transcode(job) });
	} catch (error) {
		scope.postMessage({ requestId: job.requestId, type: 'error', error: error instanceof Error
			? { name: error.name, message: error.message } : { name: 'Error', message: String(error) } });
	}
}

async function transcode(job: Job): Promise<number | Blob> {
	const reader = new scope.FileReaderSync();
	const bytes = await verifiedSndfileWasm();
	const output = await job.handle?.createSyncAccessHandle?.().catch(() => null);
	try {
		const pages: Uint8Array<ArrayBuffer>[] = [];
		let sourcePage = new Uint8Array(0);
		let sourcePageOffset = -1;
		const { inputChannelOrder } = job;
		const frameBytes = inputChannelOrder ? inputChannelOrder.length * Float32Array.BYTES_PER_ELEMENT : 1;
		const sourcePageBytes = PAGE_BYTES - PAGE_BYTES % frameBytes;
		const module = await createSndfileModule({ wasmBinary: bytes, readSource(destination, offset) {
			const end = Math.min(job.input.size, offset + destination.length);
			for (let cursor = offset; cursor < end;) {
				const start = Math.floor(cursor / sourcePageBytes) * sourcePageBytes;
				if (sourcePageOffset !== start) {
					sourcePageOffset = start;
					sourcePage = new Uint8Array(reader.readAsArrayBuffer(job.input.slice(start, start + sourcePageBytes)));
					if (inputChannelOrder) reorderAlacPcmWords(sourcePage, inputChannelOrder);
				}
				const length = Math.min(end - cursor, sourcePage.length - (cursor - start));
				if (length <= 0) throw new Error('A libsndfile input range was incomplete.');
				destination.set(sourcePage.subarray(cursor - start, cursor - start + length), cursor - offset);
				cursor += length;
			}
			return end - offset;
		}, writeOutput(source, offset) {
			if (output) return output.write(source, { at: offset });
			for (let start = 0; start < source.length;) {
				const cursor = offset + start;
				const index = Math.floor(cursor / PAGE_BYTES);
				const withinPage = cursor % PAGE_BYTES;
				const length = Math.min(source.length - start, PAGE_BYTES - withinPage);
				const page = pages[index] ??= new Uint8Array(PAGE_BYTES);
				page.set(source.subarray(start, start + length), withinPage);
				start += length;
			}
			return source.length;
		} });
		const limit = output ? job.maximumBytes : Math.min(MEMORY_OUTPUT_BYTES, job.maximumBytes);
		const size = module._scsnd_transcode(job.input.size, job.inputFormat?.word ?? 0, job.inputFormat?.sampleRate ?? 0,
			job.inputFormat?.channelCount ?? 0, job.outputWord, limit);
		if (!Number.isSafeInteger(size) || size <= 0 || size > limit) throw new Error('libsndfile could not encode this audio with the selected settings.');
		if (output) {
			output.flush();
			return size;
		}
		const parts = Array.from({ length: Math.ceil(size / PAGE_BYTES) }, (_, index) => {
			const length = Math.min(PAGE_BYTES, size - index * PAGE_BYTES);
			return pages[index]?.subarray(0, length) ?? new Uint8Array(length);
		});
		return new Blob(parts, { type: job.mimeType });
	} finally { output?.close(); }
}
