/* SPDX-License-Identifier: AGPL-3.0-only */

import { oggMetadataWasmBase64 } from './native/metadata-wasm.mjs';

const MAXIMUM_PAGE_BYTES = 27 + 255 + 255 * 255;
const MAXIMUM_COMMENT_BYTES = 16 * 1024 ** 2;

interface LiboggExports {
	readonly memory: WebAssembly.Memory;
	_initialize(): void;
	malloc(length: number): number;
	free(pointer: number): void;
	scogg_verify_page(page: number, length: number): number;
	scogg_checksum(page: number, headerLength: number, length: number): void;
	scogg_begin_comments(serial: number, packet: number, length: number): number;
	scogg_flush_comments(page: number): number;
	scogg_end_comments(): void;
}

let compiled: WebAssembly.Module | undefined;

export function createOggMetadataPages() {
	compiled ??= new WebAssembly.Module(Uint8Array.from(atob(oggMetadataWasmBase64), character => character.charCodeAt(0)));
	const exports = new WebAssembly.Instance(compiled, {
		env: { emscripten_notify_memory_growth() {} },
	}).exports as unknown as LiboggExports;
	exports._initialize();
	const page = allocate(MAXIMUM_PAGE_BYTES);
	const view = (pointer: number, length: number) => new Uint8Array(exports.memory.buffer, pointer, length);

	function allocate(length: number): number {
		const pointer = exports.malloc(length);
		if (!pointer) throw new RangeError('The Ogg metadata runtime reached its memory limit.');
		return pointer;
	}

	function verify(bytes: Uint8Array): void {
		if (bytes.length > MAXIMUM_PAGE_BYTES) throw new RangeError('The Ogg page is too large.');
		view(page, bytes.length).set(bytes);
		if (!exports.scogg_verify_page(page, bytes.length)) throw new RangeError('The Ogg page checksum or framing is invalid.');
	}

	function checksum(bytes: Uint8Array): void {
		if (bytes.length > MAXIMUM_PAGE_BYTES) throw new RangeError('The Ogg page is too large.');
		view(page, bytes.length).set(bytes);
		exports.scogg_checksum(page, 27 + bytes[26]!, bytes.length);
		bytes.set(view(page, bytes.length).subarray(22, 26), 22);
	}

	function commentPages(serial: number, packet: Uint8Array): Uint8Array<ArrayBuffer>[] {
		if (!packet.length || packet.length > MAXIMUM_COMMENT_BYTES) throw new RangeError('The Ogg comment header exceeds its bound.');
		const input = allocate(packet.length);
		try {
			view(input, packet.length).set(packet);
			if (!exports.scogg_begin_comments(serial, input, packet.length)) throw new Error('Could not submit the Ogg comment packet.');
			const parts: Uint8Array<ArrayBuffer>[] = [];
			for (let length = exports.scogg_flush_comments(page); length !== 0; length = exports.scogg_flush_comments(page)) {
				parts.push(view(page, length).slice());
			}
			return parts;
		} finally {
			exports.scogg_end_comments();
			exports.free(input);
		}
	}

	return { verify, checksum, commentPages };
}
