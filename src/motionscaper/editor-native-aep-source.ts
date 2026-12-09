/* SPDX-License-Identifier: AGPL-3.0-only */
import type { ScapeArchiveByteSource } from '../common/scape/archive-byte-source.ts';
import { AEP_LIMITS } from '../common/editor/aep-container.ts';
const FILE_PART_BYTES = 1024 * 1024;

/** Read only the capability the user selected. This never binds the AEP as a writable Save destination. */
export async function readMotionscaperNativeAepSource(input: ScapeArchiveByteSource, name: string, signal?: AbortSignal): Promise<File> {
	signal?.throwIfAborted();
	if (!Number.isSafeInteger(input.size) || input.size < 12 || input.size > AEP_LIMITS.bytes) throw new RangeError('Native AEP project exceeds its 64 MiB source budget.');
	if (!Number.isSafeInteger(input.maximumReadBytes) || input.maximumReadBytes < 1) throw new RangeError('Native AEP source range budget is invalid.');
	const read = async (offset: number, length: number) => {
		const chunk = await input.read({ offset, length, signal });
		signal?.throwIfAborted();
		if (!(chunk instanceof Uint8Array) || chunk.length !== length) throw new RangeError('Native AEP source returned an incomplete range.');
		return chunk;
	};
	const parts: Blob[] = [];
	let staging: Uint8Array<ArrayBuffer> | undefined;
	for (let offset = 0; offset < input.size; offset += FILE_PART_BYTES) {
		const partLength = Math.min(FILE_PART_BYTES, input.size - offset);
		if (partLength <= input.maximumReadBytes) {
			const chunk = await read(offset, partLength);
			const view = chunk.buffer instanceof ArrayBuffer ? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength) : new Uint8Array(chunk);
			parts.push(new Blob([view]));
			continue;
		}
		// Coalesce short grants so retained part count depends on file size alone.
		staging ??= new Uint8Array(FILE_PART_BYTES);
		for (let cursor = 0; cursor < partLength;) {
			const length = Math.min(input.maximumReadBytes, partLength - cursor);
			staging.set(await read(offset + cursor, length), cursor);
			cursor += length;
		}
		parts.push(new Blob([staging.subarray(0, partLength)]));
	}
	return new File(parts, name);
}
