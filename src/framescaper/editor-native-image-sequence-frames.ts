/* SPDX-License-Identifier: AGPL-3.0-only */

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import {
	NATIVE_MEDIA_IMAGE_SEQUENCE_PACK_MAXIMUM_CHUNK_BYTES as CHUNK_BYTES,
	NATIVE_MEDIA_IMAGE_SEQUENCE_MAXIMUM_PACK_BYTES,
} from '../common/editor/native-media-image-sequence-pack-v25.ts';
import type { NativeMediaImageSequenceV1 } from '../common/editor/native-media-image-sequence.ts';
import type { NativeMediaImageSequenceInventoryEntryV25 } from '../common/editor/native-media-image-sequence-v25.ts';
import type { FramescaperSelectedImageSequenceFile } from './editor-native-image-sequence-import.ts';
import type { FramescaperNativeOpfsByteSpool } from './native-render-opfs-spool.ts';

export type OpenFramescaperImageSequenceSpool = (byteLength: number) => Promise<FramescaperNativeOpfsByteSpool | null>;

/** Hash each frame during the picker read and replay the same bytes from bounded local storage. */
export async function withFramescaperImageSequenceFrames<Result>(
	resolved: NativeMediaImageSequenceV1,
	files: readonly FramescaperSelectedImageSequenceFile[],
	openSpool: OpenFramescaperImageSequenceSpool | undefined,
	useFrames: (entries: readonly NativeMediaImageSequenceInventoryEntryV25[],
		frameChunks: (index: number) => Iterable<Uint8Array> | AsyncIterable<Uint8Array>) => Promise<Result>,
): Promise<Result> {
	const byName = new Map(files.map((file) => [file.name, file]));
	const orderedFiles = resolved.frames.map(({ fileName }) => byName.get(fileName)!);
	const totalBytes = orderedFiles.reduce((sum, file) => sum + file.byteLength, 0);
	if (totalBytes > NATIVE_MEDIA_IMAGE_SEQUENCE_MAXIMUM_PACK_BYTES) {
		throw new RangeError('The selected image sequence exceeds the source-pack ceiling.');
	}
	let spool = await openSpool?.(totalBytes).catch(() => null) ?? null;
	const discardSpool = async (): Promise<void> => {
		const failed = spool;
		spool = null;
		await failed?.abort();
	};
	const stageChunk = async (chunk: Uint8Array): Promise<void> => {
		if (spool) await spool.write(chunk).catch(discardSpool);
	};
	try {
		const entries: NativeMediaImageSequenceInventoryEntryV25[] = [];
		const offsets: number[] = [0];
		for (const frame of resolved.frames) {
			const file = orderedFiles[frame.index]!;
			entries.push(Object.freeze({ fileName: frame.fileName, frameNumber: frame.frameNumber,
				byteLength: file.byteLength, sha256: await digestFile(file, spool ? stageChunk : null) }));
			offsets.push(offsets[frame.index]! + file.byteLength);
		}
		const replay = await spool?.complete('application/octet-stream').catch(async () => {
			await discardSpool();
			return null;
		});
		return await useFrames(entries, (index) => replay
			? readSpoolFrame(replay.bytes, offsets[index]!, offsets[index + 1]!) : orderedFiles[index]!.chunks());
	} finally {
		await discardSpool();
	}
}

async function* readSpoolFrame(bytes: Blob, start: number, end: number): AsyncGenerator<Uint8Array> {
	for (let offset = start; offset < end;) {
		const next = Math.min(end, offset + CHUNK_BYTES);
		yield new Uint8Array(await bytes.slice(offset, next).arrayBuffer());
		offset = next;
	}
}

async function digestFile(file: FramescaperSelectedImageSequenceFile, stage: ((chunk: Uint8Array) => Promise<void>) | null): Promise<string> {
	const digest = sha256.create();
	let total = 0;
	const chunks = file.chunks();
	if (!chunks || !(Symbol.iterator in Object(chunks) || Symbol.asyncIterator in Object(chunks))) {
		throw new TypeError('A selected image-sequence file stream is not iterable.');
	}
	for await (const chunk of chunks) {
		if (!(chunk instanceof Uint8Array) || chunk.byteLength === 0 || chunk.byteLength > CHUNK_BYTES) {
			throw new TypeError('A selected image-sequence file chunk is empty, oversized, or not bytes.');
		}
		total += chunk.byteLength;
		if (total > file.byteLength) throw new RangeError('A selected image-sequence file exceeds its declared length.');
		digest.update(chunk);
		if (stage) await stage(chunk);
	}
	if (total !== file.byteLength) throw new RangeError('A selected image-sequence file has a short byte stream.');
	return bytesToHex(digest.digest());
}
