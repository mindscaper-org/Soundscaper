/* SPDX-License-Identifier: AGPL-3.0-only */

import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';

import { readClosedDomainRecord } from '../src/common/foundation/closed-domain-value.ts';
import { tracktionRenderReadBytes, type TracktionRenderFile } from '../src/soundscaper/tracktion-snapshot-render-contract.ts';

interface RenderFile extends TracktionRenderFile {
	readonly handle: FileHandle;
	readonly cleanup: () => Promise<void>;
	reading: boolean;
}

/** The renderer can read one published float WAV per document without acquiring its path. */
export function createTracktionRenderFiles() {
	const files = new Map<object, RenderFile>();
	const retired = new WeakSet<object>();
	const releasing = new Map<object, Promise<void>>();
	let disposal: Promise<void> | undefined;
	const canPublish = (owner: object): boolean => !disposal && !retired.has(owner) && !files.has(owner) && !releasing.has(owner);

	async function publish(owner: object, path: string, maximumBytes: number, cleanup: () => Promise<void>): Promise<TracktionRenderFile> {
		const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		try {
			const file = await handle.stat();
			if (!file.isFile() || file.size <= 0 || file.size > maximumBytes) throw new Error('Tracktion produced an invalid WAV file.');
			if (!canPublish(owner)) {
				throw new Error('The Tracktion render document cannot receive another file.');
			}
			const id = randomBytes(16).toString('hex');
			files.set(owner, { id, size: file.size, handle, cleanup, reading: false });
			return { id, size: file.size };
		} catch (error) {
			await handle.close();
			throw error;
		}
	}

	async function read(owner: object, value: unknown): Promise<ArrayBuffer> {
		const { id, offset, length } = readClosedDomainRecord(value, 'Tracktion render read', ['id', 'offset', 'length']);
		const file = files.get(owner);
		if (!file || file.id !== id) throw new Error('The Tracktion render file is unavailable.');
		if (file.reading || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0
			|| typeof length !== 'number' || !Number.isSafeInteger(length) || length <= 0
			|| length > tracktionRenderReadBytes || offset > file.size - length) {
			throw new RangeError('Tracktion requires one bounded render file read at a time.');
		}
		const bytes = new Uint8Array(length);
		file.reading = true;
		try {
			let cursor = 0;
			while (cursor < length) {
				const { bytesRead } = await file.handle.read(bytes, cursor, length - cursor, offset + cursor);
				if (!bytesRead) throw new Error('The Tracktion render file ended early.');
				cursor += bytesRead;
			}
			return bytes.buffer;
		} finally { file.reading = false; }
	}

	async function release(owner: object, id: unknown): Promise<boolean> {
		const file = files.get(owner);
		if (!file || file.id !== id) return false;
		await remove(owner, file);
		return true;
	}

	function remove(owner: object, file: RenderFile): Promise<void> {
		files.delete(owner);
		const removal = file.handle.close().finally(file.cleanup).finally(() => { releasing.delete(owner); });
		releasing.set(owner, removal);
		return removal;
	}

	async function revokeOwner(owner: object): Promise<void> {
		retired.add(owner);
		const file = files.get(owner);
		await (file ? remove(owner, file) : releasing.get(owner));
	}

	function dispose(): Promise<void> {
		disposal ??= Promise.allSettled([...files.keys(), ...releasing.keys()].map(revokeOwner)).then(results => {
			for (const result of results) if (result.status === 'rejected') throw result.reason;
		});
		return disposal;
	}
	return { publish, read, release, revokeOwner, dispose, canPublish, owns: (owner: object, id: unknown) => typeof id === 'string' && files.get(owner)?.id === id };
}
