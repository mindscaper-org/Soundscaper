/* SPDX-License-Identifier: AGPL-3.0-only */

import { LEGACY_VIDEO_EDITING_MIME, LEGACY_VIDEO_INPUT_LIMIT, LEGACY_VIDEO_OUTPUT_LIMIT } from './legacy-video-format.ts';
import { LEGACY_VIDEO_MEMORY_BYTES, openWmvRuntime } from './wmv-runtime.ts';

const BLOCK_BYTES = 1024 * 1024;
const MAX_WRITE_BYTES = 32768;

export async function transcodeLegacyVideo(
	input: Uint8Array | Blob, load: () => Promise<Uint8Array>, pictureOnly = false, signal?: AbortSignal,
): Promise<Blob> {
	signal?.throwIfAborted();
	const inputBytes = input instanceof Blob ? input.size : input.byteLength;
	if (!Number.isSafeInteger(inputBytes) || inputBytes < 1 || inputBytes > LEGACY_VIDEO_INPUT_LIMIT) {
		throw new RangeError('Legacy video import requires a file up to 32 MiB.');
	}
	const blocks: Uint8Array<ArrayBuffer>[] = [];
	let length = 0;
	const runtime = await openWmvRuntime(load, { maximumMemory: LEGACY_VIDEO_MEMORY_BYTES, writeIngest });
	signal?.throwIfAborted();
	const pointer = runtime.allocate(inputBytes);
	try {
		if (input instanceof Blob) {
			for (let offset = 0; offset < inputBytes; offset += BLOCK_BYTES) {
				const count = Math.min(BLOCK_BYTES, inputBytes - offset);
				const chunk = await input.slice(offset, offset + count).arrayBuffer();
				signal?.throwIfAborted();
				if (chunk.byteLength !== count) throw new Error('Legacy video import received a short source read.');
				new Uint8Array(runtime.memory.buffer, pointer + offset, count).set(new Uint8Array(chunk));
			}
		} else new Uint8Array(runtime.memory.buffer, pointer, inputBytes).set(input);
		const result = runtime.call('ingest', pointer, inputBytes, Number(pictureOnly));
		if (result === -1) throw new Error('The file has an unsupported legacy video container or codec.');
		if (result === -2) throw new Error('The legacy video picture has unsupported geometry or timing.');
		if (result === -3) throw new Error('The legacy video has an unsupported audio track.');
		if (result === -5) throw new Error('The legacy video picture could not be decoded or has discontinuous timing.');
		if (result === -6) throw new Error('The legacy video audio could not be decoded or has discontinuous timing.');
		if (result <= 0 || result !== length) throw new Error('Legacy video conversion failed or exceeded its output limit.');
		const tail = blocks.at(-1)!;
		blocks[blocks.length - 1] = tail.subarray(0, length % BLOCK_BYTES || BLOCK_BYTES);
		return new Blob(blocks, { type: LEGACY_VIDEO_EDITING_MIME });
	} finally { runtime.call('free', pointer); }

	function writeIngest(memory: WebAssembly.Memory, pointer: number, offset: number, count: number): number {
		const limit = offset + count;
		if (count < 1 || count > MAX_WRITE_BYTES || pointer < 1 || pointer + count > memory.buffer.byteLength
			|| offset < 0 || offset > length || limit > LEGACY_VIDEO_OUTPUT_LIMIT) return -1;
		const source = new Uint8Array(memory.buffer, pointer, count);
		let position = offset;
		while (position < limit) {
			const blockIndex = Math.floor(position / BLOCK_BYTES);
			const blockOffset = position % BLOCK_BYTES;
			const size = Math.min(BLOCK_BYTES - blockOffset, limit - position);
			const block = blocks[blockIndex] ??= new Uint8Array(BLOCK_BYTES);
			block.set(source.subarray(position - offset, position - offset + size), blockOffset);
			position += size;
		}
		length = Math.max(length, limit);
		return count;
	}
}
