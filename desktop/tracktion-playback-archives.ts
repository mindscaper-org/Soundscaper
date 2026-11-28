/* SPDX-License-Identifier: AGPL-3.0-only */

import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';

import type { ScapeArchiveByteSource } from '../src/common/scape/archive-byte-source.ts';
import { isTracktionPlaybackRate } from '../src/soundscaper/tracktion-edit-projection.ts';
import type { TracktionOpenedProject } from '../src/soundscaper/tracktion-project-contract.ts';
import { validateDeclaredSize } from './validation.js';
import { AtomicSaveManager, SaveTargetStore } from './save-targets.js';
import { readTracktionLegacyProject } from './tracktion-project-files.ts';

type OpenEdit = (source: ScapeArchiveByteSource, playbackRate: number, signal: AbortSignal) => Promise<TracktionOpenedProject>;
type OpenedArchive = Readonly<{ opened: TracktionOpenedProject; byteLength: number }>;

interface Destination {
	readonly directory: string;
	readonly path: string;
	readonly writeId: string;
	readonly chunkSize: number;
}

interface Upload {
	readonly controller: AbortController;
	readonly playbackRate: number;
	readonly destination: Promise<Destination>;
	opening?: Promise<OpenedArchive>;
	cleanup?: Promise<void>;
}

/** Each editor document may stage one archive in the main process's private scratch directory. */
export function createTracktionPlaybackArchives(scratchRoot: string) {
	const targets = new SaveTargetStore();
	const saves = new AtomicSaveManager({ targets });
	const uploads = new Map<object, Upload>();
	const retired = new WeakSet<object>();
	let disposal: Promise<void> | undefined;
	return { begin, write, finish, abort, revokeOwner, dispose };

	async function begin(owner: object, size: unknown, playbackRate: unknown) {
		const maximumSize = validateDeclaredSize(size);
		if (!maximumSize) throw new RangeError('A Tracktion playback archive cannot be empty.');
		if (!isTracktionPlaybackRate(playbackRate)) throw new RangeError('The Tracktion playback rate is out of range.');
		if (disposal || retired.has(owner)) throw new Error('The Tracktion playback document is no longer current.');
		if (uploads.has(owner)) throw new Error('This document already has a Tracktion playback archive.');
		const controller = new AbortController();
		const upload: Upload = { controller, playbackRate, destination: openDestination(owner, maximumSize, controller.signal) };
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

	async function finish(owner: object, id: unknown, open: OpenEdit): Promise<OpenedArchive> {
		const upload = uploads.get(owner);
		const destination = await availableDestination(upload, id);
		// Recheck after the destination promise in case close and finish arrived together.
		if (!upload || upload.opening || upload.controller.signal.aborted) throw new Error('The Tracktion playback archive is no longer writable.');
		upload.opening = openArchive(owner, upload, destination, open).finally(() => clean(owner, upload));
		return await upload.opening;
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
		const directory = await mkdtemp(join(await realpath(scratchRoot), 'playback-archive-'));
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

	async function openArchive(owner: object, upload: Upload, destination: Destination, open: OpenEdit): Promise<OpenedArchive> {
		const { signal } = upload.controller;
		const { byteLength } = await saves.finish(destination.writeId, { owner });
		signal.throwIfAborted();
		const opened = await readTracktionLegacyProject(destination.path, (source) => open(source, upload.playbackRate, signal));
		return { opened, byteLength };
	}

	async function cancel(owner: object, upload: Upload): Promise<void> {
		upload.controller.abort();
		await upload.opening?.catch(() => undefined);
		await clean(owner, upload);
	}

	function clean(owner: object, upload: Upload): Promise<void> {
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

async function availableDestination(upload: Upload | undefined, id: unknown): Promise<Destination> {
	if (!upload || typeof id !== 'string') throw new Error('The Tracktion playback archive is unknown.');
	const destination = await upload.destination;
	upload.controller.signal.throwIfAborted();
	if (destination.writeId !== id || upload.opening) throw new Error('The Tracktion playback archive is no longer writable.');
	return destination;
}
