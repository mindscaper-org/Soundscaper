/* SPDX-License-Identifier: AGPL-3.0-only */

import { SCAPE_ARCHIVE_LIMITS } from '../../../src/common/scape/archive-limits.ts';
import { tracktionMediaReadHeader, tracktionMediaReadLimit, type TracktionMediaRequest } from '../../../src/soundscaper/tracktion-media-wire.ts';

interface MediaFileRuntime {
	HEAPU8: Uint8Array;
	_malloc(size: number): number;
	_free(pointer: number): void;
	_soundscaper_create_media_source(path: number, token: number, byteLength: number, reverseHeaderBytes: number, reverseFrameBytes: number): number;
}

const readTimeoutMs = 10_000;

export function createTracktionMediaFiles(postRead: (request: TracktionMediaRequest) => void, readFailed: () => void) {
	const encoder = new TextEncoder();
	const files = new Map<number, { archive: number; sourceId: string; header: Uint8Array }>();
	let nextToken = 0;
	let buffer: SharedArrayBuffer | undefined;
	return { forArchive, read, release: (token: number) => { files.delete(token); } };

	function forArchive(runtime: MediaFileRuntime, archive: number, sourceIds: readonly string[] | undefined, directory: string) {
		if (sourceIds === undefined) return undefined;
		if (!Array.isArray(sourceIds) || sourceIds.length > SCAPE_ARCHIVE_LIMITS.maximumEntryCount
			|| sourceIds.some(source => typeof source !== 'string' || !source.length)) throw new TypeError('Invalid Tracktion PCM sources.');
		const unique = new Set(sourceIds);
		if (unique.size !== sourceIds.length) throw new TypeError('Duplicate Tracktion PCM sources.');
		return { sourceIds: unique, register };

		function register(sourceId: string, path: string, byteLength: number, header: Uint8Array, reverseFrameBytes = 0): void {
			const token = ++nextToken;
			const name = encoder.encode(`/projects/${directory}/${path}\0`);
			const pointer = runtime._malloc(name.byteLength);
			if (!pointer) throw new Error('Tracktion ran out of memory');
			try {
				runtime.HEAPU8.set(name, pointer);
				files.set(token, { archive, sourceId, header });
				if (!runtime._soundscaper_create_media_source(pointer, token, byteLength,
					reverseFrameBytes ? header.byteLength : 0, reverseFrameBytes)) throw new Error('Tracktion could not open a PCM source.');
			} catch (error) {
				files.delete(token);
				throw error;
			} finally { runtime._free(pointer); }
		}
	}

	function read(token: number, offset: number, destination: Uint8Array): boolean {
		const file = files.get(token);
		if (!file || !Number.isSafeInteger(offset) || offset < 0) return false;
		const prefix = Math.min(destination.length, Math.max(0, file.header.length - offset));
		if (prefix) destination.set(file.header.subarray(offset, offset + prefix));
		for (let written = prefix; written < destination.length;) {
			const length = Math.min(tracktionMediaReadLimit, destination.length - written);
			const size = tracktionMediaReadHeader + length;
			if (!buffer || buffer.byteLength < size) buffer = new SharedArrayBuffer(size);
			const response = buffer;
			const state = new Int32Array(response, 0, 1);
			Atomics.store(state, 0, 0);
			postRead({ mediaRead: file.archive, sourceId: file.sourceId, offset: offset + written, length, response });
			if (!waitForMedia(state)) {
				buffer = undefined;
				readFailed();
				return false;
			}
			destination.set(new Uint8Array(response, tracktionMediaReadHeader, length), written);
			written += length;
		}
		return true;
	}
}

function waitForMedia(state: Int32Array): boolean {
	let observed = Atomics.load(state, 0);
	while (observed === 0 || observed > 1) {
		const result = Atomics.wait(state, 0, observed, readTimeoutMs);
		const next = Atomics.load(state, 0);
		if (result === 'timed-out' && next === observed) return false;
		observed = next;
	}
	return observed === 1;
}
