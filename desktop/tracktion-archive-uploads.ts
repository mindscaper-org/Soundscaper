/* SPDX-License-Identifier: AGPL-3.0-only */

import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';

import type { ScapeArchiveByteSource } from '../src/common/scape/archive-byte-source.ts';
import { validateDeclaredSize } from './validation.js';
import { AtomicSaveManager, SaveTargetStore } from './save-targets.js';
import { readTracktionLegacyProject } from './tracktion-project-files.ts';

export type TracktionArchiveConsumer<Context, Result> = (source: ScapeArchiveByteSource, context: Context, signal: AbortSignal) => Promise<Result>;
type ConsumedArchive<Result> = Readonly<{ result: Result; byteLength: number }>;

interface Destination {
	readonly directory: string;
	readonly path: string;
	readonly writeId: string;
	readonly chunkSize: number;
}

interface Upload<Context, Result> {
	readonly controller: AbortController;
	readonly context: Context;
	readonly destination: Promise<Destination>;
	processing?: Promise<ConsumedArchive<Result>>;
	cleanup?: Promise<void>;
}

/** Each editor document may stage one archive per operation in main-owned scratch storage. */
export function createTracktionArchiveUploads<Context, Result>(scratchRoot: string, purpose: 'playback' | 'render') {
	const targets = new SaveTargetStore();
	const saves = new AtomicSaveManager({ targets });
	const uploads = new Map<object, Upload<Context, Result>>();
	const retired = new WeakSet<object>();
	let disposal: Promise<void> | undefined;
	return { begin, write, finish, abort, revokeOwner, dispose };

	async function begin(owner: object, size: unknown, context: Context) {
		const maximumSize = validateDeclaredSize(size);
		if (!maximumSize) throw new RangeError('A Tracktion project archive cannot be empty.');
		if (disposal || retired.has(owner)) throw new Error('The Tracktion document is no longer current.');
		if (uploads.has(owner)) throw new Error(`This document already has a Tracktion ${purpose} archive.`);
		const controller = new AbortController();
		const upload: Upload<Context, Result> = { controller, context, destination: openDestination(owner, maximumSize, controller.signal) };
		uploads.set(owner, upload);
		try {
			const { writeId, chunkSize } = await upload.destination;
			controller.signal.throwIfAborted();
			return { writeId, chunkSize };
		} catch (error) {
			await clean(owner, upload);
			throw error;
		}
	}

	async function write(owner: object, id: unknown, offset: unknown, bytes: unknown) {
		const upload = uploads.get(owner);
		const destination = await availableDestination(upload, id);
		return await saves.writeChunk({ owner, writeId: destination.writeId, offset, bytes });
	}

	async function finish(owner: object, id: unknown, consume: TracktionArchiveConsumer<Context, Result>): Promise<ConsumedArchive<Result>> {
		const upload = uploads.get(owner);
		const destination = await availableDestination(upload, id);
		// Recheck after the destination promise in case close and finish arrived together.
		if (!upload || upload.processing || upload.controller.signal.aborted) throw new Error('The Tracktion archive is no longer writable.');
		upload.processing = consumeArchive(owner, upload, destination, consume).finally(() => clean(owner, upload));
		return await upload.processing;
	}

	async function abort(owner: object, id: unknown): Promise<boolean> {
		const upload = uploads.get(owner);
		if (!upload || (await upload.destination.catch(() => null))?.writeId !== id) return false;
		await cancel(owner, upload);
		return true;
	}

	async function revokeOwner(owner: object): Promise<void> {
		retired.add(owner);
		const upload = uploads.get(owner);
		try { if (upload) await cancel(owner, upload); }
		finally { await saves.revokeOwner(owner); }
	}

	function dispose(): Promise<void> {
		disposal ??= Promise.allSettled([...uploads.keys()].map(revokeOwner)).then(async (results) => {
			await saves.dispose();
			for (const result of results) if (result.status === 'rejected') throw result.reason;
		});
		return disposal;
	}

	async function openDestination(owner: object, maximumSize: number, signal: AbortSignal): Promise<Destination> {
		await mkdir(scratchRoot, { recursive: true, mode: 0o700 });
		const directory = await mkdtemp(join(await realpath(scratchRoot), `${purpose}-archive-`));
		const path = join(directory, 'project.sscape');
		try {
			signal.throwIfAborted();
			const { id: targetId } = targets.registerPath(path, { owner, purpose: 'project', beforeCommit: () => signal.throwIfAborted() });
			try { return { directory, path, ...await saves.begin({ owner, targetId, maximumSize }) }; }
			finally { targets.release(targetId, { owner }); }
		} catch (error) {
			await rm(directory, { force: true, recursive: true });
			throw error;
		}
	}

	async function consumeArchive(owner: object, upload: Upload<Context, Result>, destination: Destination,
		consume: TracktionArchiveConsumer<Context, Result>): Promise<ConsumedArchive<Result>> {
		const { signal } = upload.controller;
		const { byteLength } = await saves.finish(destination.writeId, { owner });
		signal.throwIfAborted();
		const result = await readTracktionLegacyProject(destination.path, (source) => consume(source, upload.context, signal));
		return { result, byteLength };
	}

	async function cancel(owner: object, upload: Upload<Context, Result>): Promise<void> {
		upload.controller.abort();
		await upload.processing?.catch(() => undefined);
		await clean(owner, upload);
	}

	function clean(owner: object, upload: Upload<Context, Result>): Promise<void> {
		upload.cleanup ??= (async () => {
			try {
				const destination = await upload.destination.catch(() => null);
				if (!destination) return;
				try { await saves.abort(destination.writeId, { owner }); }
				finally { await rm(destination.directory, { force: true, recursive: true }); }
			} finally { uploads.delete(owner); }
		})();
		return upload.cleanup;
	}
}

async function availableDestination(upload: Upload<unknown, unknown> | undefined, id: unknown): Promise<Destination> {
	if (!upload || typeof id !== 'string') throw new Error('The Tracktion archive is unknown.');
	const destination = await upload.destination;
	upload.controller.signal.throwIfAborted();
	if (destination.writeId !== id || upload.processing) throw new Error('The Tracktion archive is no longer writable.');
	return destination;
}
