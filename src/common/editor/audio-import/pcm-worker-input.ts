/* SPDX-License-Identifier: AGPL-3.0-only */
import { raceAbortableRead } from '../../foundation/abort-race.ts';
import { LARGE_AUDIO_FILE_BYTES } from '../large-audio-policy.ts';

export const PCM_WORKER_COPIED_INPUT_LIMIT_BYTES = 32 * 1024 * 1024;
const READ_WINDOW_BYTES = 256 * 1024;

export async function makePcmWorkerInput(file: Blob, signal?: AbortSignal): Promise<Blob | ArrayBuffer> {
	signal?.throwIfAborted();
	if (!(file instanceof Blob) || !validSize(file.size, LARGE_AUDIO_FILE_BYTES)) throw invalidInput();
	const prototype: unknown = Object.getPrototypeOf(file);
	if (prototype === Blob.prototype || typeof File === 'function' && prototype === File.prototype) return file;
	// Desktop selections and virtual sources use custom readers lost by cloning.
	const size = file.size;
	if (size > PCM_WORKER_COPIED_INPUT_LIMIT_BYTES) throw new RangeError('This audio source requires a bounded copy of at most 32 MiB.');
	const input = await raceAbortableRead(() => file.arrayBuffer(), signal);
	signal?.throwIfAborted();
	if (input.byteLength !== size || file.size !== size) throw new RangeError('The selected audio source returned an incomplete read.');
	return input;
}

/** Use one bounded window for adjacent synchronous FFmpeg reads. */
export function readPcmWorkerInput(input: Blob | ArrayBuffer): { size: number; read: (offset: number, length: number) => Uint8Array } {
	if (input instanceof ArrayBuffer && validSize(input.byteLength, PCM_WORKER_COPIED_INPUT_LIMIT_BYTES)) {
		const bytes = new Uint8Array(input);
		return { size: bytes.byteLength, read(offset, length) {
			assertRange(bytes.byteLength, offset, length);
			return bytes.subarray(offset, offset + length);
		} };
	}
	if (!(input instanceof Blob) || !validSize(input.size, LARGE_AUDIO_FILE_BYTES)) throw invalidInput();
	const source = input;
	const { size } = source;
	const { FileReaderSync: Reader } = globalThis as typeof globalThis & {
		FileReaderSync: new () => { readAsArrayBuffer(blob: Blob): ArrayBuffer };
	};
	const reader = new Reader();
	let start = 0, window = new Uint8Array<ArrayBuffer>();
	return { size, read(offset, length) {
		assertRange(size, offset, length);
		if (length > READ_WINDOW_BYTES) return readExact(offset, length);
		if (offset < start || offset + length > start + window.byteLength) {
			start = offset;
			window = readExact(start, Math.min(READ_WINDOW_BYTES, size - start));
		}
		return window.subarray(offset - start, offset - start + length);
	} };

	function readExact(offset: number, length: number): Uint8Array<ArrayBuffer> {
		const bytes = reader.readAsArrayBuffer(source.slice(offset, offset + length));
		if (bytes.byteLength !== length) throw new RangeError('The compressed audio source returned an incomplete worker read.');
		return new Uint8Array(bytes);
	}
}

function validSize(size: number, maximum: number): boolean {
	return Number.isSafeInteger(size) && size >= 1 && size <= maximum;
}

function assertRange(size: number, offset: number, length: number): void {
	if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 1 || length > size - offset) {
		throw new RangeError('The compressed audio reader requested an invalid range.');
	}
}

function invalidInput(): RangeError { return new RangeError('The audio source exceeds the import size limit.'); }
