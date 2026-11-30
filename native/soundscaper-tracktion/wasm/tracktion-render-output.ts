/* SPDX-License-Identifier: AGPL-3.0-only */

import type { SyncFileHandleLike } from '../../../src/common/editor/storage/opfs-sync-worker-runtime.ts';
import { tracktionWebRenderFileBytes } from '../../../src/soundscaper/tracktion-snapshot-render-contract.ts';
import type { TracktionVirtualFilesystem } from './tracktion-project-store.ts';

interface Runtime {
	readonly FS: TracktionVirtualFilesystem;
	_soundscaper_mount_render_output(): number;
}

interface Scratch {
	size(): number;
	read(bytes: Uint8Array, offset: number): number;
	write(bytes: Uint8Array, offset: number): number;
	finish(): Blob | undefined;
	close(): void;
}

const directory = '/stream-exchange/output';
const maximumMemoryFileBytes = 256 * 1024 * 1024;
const memoryBlockBytes = 256 * 1024;
const ioFailure = -29;

interface RenderDestination {
	readonly maximumBytes: unknown;
	readonly handle?: FileSystemFileHandle;
	readonly requireStorage?: true;
}

/** Mount a writable file for one native render, including its RIFF header rewrites. */
export function createTracktionRenderOutput() {
	let mounted = false;
	let active: { file?: number; scratch: Scratch; maximumBytes: number } | undefined;
	return { render, fileOperation };

	async function render<Result extends { readonly error?: string }>(runtime: Runtime, asset: string,
		{ maximumBytes, handle, requireStorage }: RenderDestination, command: () => Promise<Result>) {
		if (typeof maximumBytes !== 'number' || !Number.isSafeInteger(maximumBytes) || maximumBytes <= 44 || maximumBytes > tracktionWebRenderFileBytes) {
			throw new RangeError('The Tracktion render file size is invalid.');
		}
		if (active) throw new Error('A Tracktion render file is already open.');
		if (!mounted) {
			runtime.FS.mkdirTree('/stream-exchange');
			if (!runtime._soundscaper_mount_render_output()) throw new Error('Tracktion could not mount render storage.');
			mounted = true;
		}
		const scratch = await openScratch(handle, maximumBytes, requireStorage);
		const path = `${directory}/${asset}.wav`;
		active = { scratch, maximumBytes };
		try {
			const result = await command();
			if (result.error) return result;
			const outputFile = scratch.finish();
			return { ...result, outputFile };
		} finally {
			try {
				if (runtime.FS.findObject(path)) runtime.FS.unlink(path);
			} finally {
				active = undefined;
				scratch.close();
			}
		}
	}

	function fileOperation(kind: 'allocate' | 'release' | 'size' | 'read' | 'write', file: number, offset = 0, bytes?: Uint8Array): number {
		const current = active;
		if (!current) return ioFailure;
		if (kind === 'allocate') current.file ??= file;
		if (file !== current.file) return ioFailure;
		try {
			if (kind === 'size') return current.scratch.size();
			if (kind === 'allocate' || kind === 'release') return 0;
			if (!bytes || !Number.isSafeInteger(offset) || offset < 0) return ioFailure;
			if (kind === 'write' && bytes.length > current.maximumBytes - offset) return ioFailure;
			return current.scratch[kind](bytes, offset);
		} catch { return ioFailure; }
	}
}

async function openScratch(handle: FileSystemFileHandle | undefined, maximumBytes: number, requireStorage?: true): Promise<Scratch> {
	const syncHandle = handle as unknown as SyncFileHandleLike | undefined;
	const access = await syncHandle?.createSyncAccessHandle?.().catch(() => undefined);
	if (access) return {
		size: () => access.getSize(),
		read: (bytes, at) => access.read(bytes, { at }),
		write: (bytes, at) => access.write(bytes, { at }),
		finish: () => { access.flush(); return undefined; },
		close: () => { access.close(); },
	};
	if (requireStorage || maximumBytes > maximumMemoryFileBytes) throw new Error('This Tracktion render requires temporary browser file storage.');
	return openMemoryScratch();
}

// Keep the fallback out of the WASM heap and publish it as a range-readable Blob.
function openMemoryScratch(): Scratch {
	const blocks = new Map<number, Uint8Array<ArrayBuffer>>();
	let size = 0;
	return {
		size: () => size,
		read(bytes, offset) {
			const length = Math.min(bytes.length, Math.max(0, size - offset));
			visit(offset, length, (index, position, start, count) => {
				const block = blocks.get(index);
				if (block) bytes.set(block.subarray(position, position + count), start);
				else bytes.fill(0, start, start + count);
			});
			return length;
		},
		write(bytes, offset) {
			visit(offset, bytes.length, (index, position, start, count) => {
				let block = blocks.get(index);
				if (!block) { block = new Uint8Array(memoryBlockBytes); blocks.set(index, block); }
				block.set(bytes.subarray(start, start + count), position);
			});
			size = Math.max(size, offset + bytes.length);
			return bytes.length;
		},
		finish() {
			const empty = new Uint8Array(memoryBlockBytes);
			const parts = Array.from({ length: Math.ceil(size / memoryBlockBytes) }, (_, index) =>
				(blocks.get(index) ?? empty).subarray(0, Math.min(memoryBlockBytes, size - index * memoryBlockBytes)));
			return new Blob(parts, { type: 'audio/wav' });
		},
		close: () => { blocks.clear(); },
	};

	function visit(offset: number, length: number, use: (index: number, position: number, start: number, length: number) => void): void {
		for (let start = 0; start < length;) {
			const index = Math.floor((offset + start) / memoryBlockBytes);
			const position = (offset + start) % memoryBlockBytes;
			const count = Math.min(length - start, memoryBlockBytes - position);
			use(index, position, start, count);
			start += count;
		}
	}
}
