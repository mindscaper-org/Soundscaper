/* SPDX-License-Identifier: AGPL-3.0-only */

import { lstat, realpath, rm, statfs } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import type { FramescaperMediaHostDescriptor } from './framescaper-media-host-payload.ts';
import { acquireNativeMediaFileLease } from './native-media-filesystem-lease.ts';
import { createIsolatedNativeMediaHostProcessInvoker } from './native-media-isolated-host-process.ts';
import { createPrivateScratchDirectory } from './private-scratch-directory.ts';

const MAXIMUM_BYTES = 4 * 1024 ** 3;
const MINIMUM_FREE_BYTES = 64 * 1024 ** 2;

interface ImportedVideo {
	readonly path: string;
	readonly displayName: string;
	dispose(): Promise<void>;
}

export class FramescaperLegacyVideoImport {
	readonly #root: string;
	readonly #descriptor: () => FramescaperMediaHostDescriptor | null;
	#active: Readonly<{ owner: object; controller: AbortController; completion: Promise<unknown> }> | null = null;
	#closed = false;

	constructor(root: string, descriptor: () => FramescaperMediaHostDescriptor | null) {
		this.#root = root;
		this.#descriptor = descriptor;
	}

	async ingest<Result>(path: string, owner: object, register: (media: ImportedVideo) => Promise<Result>): Promise<Result> {
		const descriptor = this.#closed ? null : this.#descriptor();
		if (!descriptor) throw new Error('Enable Native media in Framescaper preferences and use a build with the authenticated media host to import H.26x or MPEG-2 video.');
		if (this.#active) throw new Error('A native legacy video import is already running.');
		const controller = new AbortController();
		const completion = this.#convert(path, descriptor, controller.signal, register);
		this.#active = { owner, controller, completion };
		try {
			return await completion;
		} finally {
			this.#active = null;
		}
	}

	async revokeOwner(owner: object): Promise<void> {
		if (this.#active?.owner === owner) await this.cancel();
	}

	async cancel(): Promise<void> {
		const active = this.#active;
		if (!active) return;
		active.controller.abort();
		await active.completion.catch(() => undefined);
	}

	async dispose(): Promise<void> {
		this.#closed = true;
		await this.cancel();
	}

	async #convert<Result>(
		selected: string, descriptor: FramescaperMediaHostDescriptor, signal: AbortSignal,
		register: (media: ImportedVideo) => Promise<Result>,
	): Promise<Result> {
		const path = await realpath(selected);
		const source = await acquireNativeMediaFileLease({ path, maximumBytes: MAXIMUM_BYTES, signal });
		let directory: string | null = null;
		try {
			signal.throwIfAborted();
			directory = await realpath(await createPrivateScratchDirectory(this.#root, 'video-'));
			const disk = await statfs(directory, { bigint: true });
			const freeBytes = disk.bavail * disk.bsize - BigInt(MINIMUM_FREE_BYTES);
			const maximumOutputBytes = Number(freeBytes > BigInt(MAXIMUM_BYTES) ? BigInt(MAXIMUM_BYTES) : freeBytes);
			if (maximumOutputBytes < MINIMUM_FREE_BYTES) throw new Error('There is insufficient scratch space for native video import.');
			const output = join(directory, 'editing.webm');
			signal.throwIfAborted();
			const invoke = createIsolatedNativeMediaHostProcessInvoker(descriptor);
			const job = invoke({
				executablePath: descriptor.path, operation: 'media-ingest', plan: null,
				sources: [{ path, role: 'original', sha256: source.authenticated.sha256,
					byteLength: source.authenticated.byteLength }],
				videoTimingAssets: [], backend: 'native-cpu', maximumOutputBytes, scratchPath: directory,
				decodeOutputPath: output, destinationRoot: null, temporaryOutputPath: null,
				proxyRecipe: null, imageSequence: null,
			});
			const cancel = () => { void job.cancel().catch(() => undefined); };
			signal.addEventListener('abort', cancel, { once: true });
			try {
				const result = await job.completion;
				signal.throwIfAborted();
				if (result.exitCode !== 0) throw new Error('The native media host could not import this video.');
				const receipt = JSON.parse(result.stdout) as { contractVersion?: unknown; operation?: unknown; byteLength?: unknown };
				const details = await lstat(output);
				if (receipt.contractVersion !== 1 || receipt.operation !== 'media-ingest'
					|| !details.isFile() || details.isSymbolicLink() || details.size < 1
					|| details.size > maximumOutputBytes || details.size !== receipt.byteLength) {
					throw new Error('The native video import returned an invalid editing file.');
				}
				await source.revalidate(signal);
				await source.close();
				signal.throwIfAborted();
				if (this.#descriptor() !== descriptor) throw new Error('Native media was disabled during video import.');
				const publishedDirectory = directory;
				const reference = await register({
					path: output,
					displayName: `${basename(selected, extname(selected))}.webm`,
					dispose: () => rm(publishedDirectory, { recursive: true, force: true, maxRetries: 2 }),
				});
				directory = null;
				return reference;
			} finally {
				signal.removeEventListener('abort', cancel);
			}
		} finally {
			await Promise.all([
				source.close(),
				directory === null ? Promise.resolve() : rm(directory, { recursive: true, force: true, maxRetries: 2 }),
			]);
		}
	}
}
