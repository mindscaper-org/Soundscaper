/* SPDX-License-Identifier: AGPL-3.0-only */

import { createHash } from 'node:crypto';
import { constants as fileConstants, type Stats } from 'node:fs';
import { lstat, open, type FileHandle } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { raceAbortablePromise } from '../src/common/foundation/abort-race.ts';
import { isSafeIntegerInRange } from '../src/common/foundation/safe-integer-range.ts';
import { isNonEmptyString } from '../src/common/foundation/scalar-admission.ts';

const READ_CHUNK_BYTES = 1024 * 1024;
const MAXIMUM_VERIFIED_RANGE_FILES = 256;
const MAXIMUM_CACHED_READ_DOCUMENTS = 4;
const MAXIMUM_CACHED_READ_DOCUMENT_BYTES = 8 * 1024 * 1024;
let idleVerificationBuffer: Uint8Array | undefined;

interface VerifiedProjectDocument {
	readonly text: string;
	readonly byteLength: number;
	readonly sha256: string;
}

const projectDocuments = new WeakMap<object, VerifiedProjectDocument>();

/** Retain recently opened document proofs within a shared byte budget for one Main host. */
export class SoundscaperDesktopProjectLibraryDocumentEvidenceCache {
	readonly #documents = new Map<string, Readonly<{ document: object; byteLength: number }>>();
	#byteLength = 0;

	get(sha256: string): object | undefined {
		return this.#documents.get(sha256)?.document;
	}

	remember(document: object): void {
		const proof = projectDocuments.get(document);
		if (!proof || proof.byteLength > MAXIMUM_CACHED_READ_DOCUMENT_BYTES) return;
		const { sha256, byteLength } = proof;
		this.#byteLength -= this.#documents.get(sha256)?.byteLength ?? 0;
		this.#documents.delete(sha256);
		this.#documents.set(sha256, { document, byteLength });
		this.#byteLength += byteLength;
		while (this.#documents.size > MAXIMUM_CACHED_READ_DOCUMENTS || this.#byteLength > MAXIMUM_CACHED_READ_DOCUMENT_BYTES) {
			const oldest = this.#documents.entries().next().value;
			if (!oldest) break;
			this.#documents.delete(oldest[0]);
			this.#byteLength -= oldest[1].byteLength;
		}
	}
}

export interface SoundscaperDesktopProjectLibraryFileSnapshot {
	readonly dev: number;
	readonly ino: number;
	readonly size: number;
	readonly mtimeMs: number;
	readonly ctimeMs: number;
	readonly byteLength: number;
	readonly sha256: string;
}

interface FileInspectionOptions {
	readonly collect?: boolean;
	readonly entry?: Stats;
	readonly previous?: Readonly<SoundscaperDesktopProjectLibraryFileSnapshot>;
	readonly onChunk?: (chunk: Uint8Array) => void;
}

export type SoundscaperDesktopProjectLibraryFileVerifier = (
	path: string,
	byteLength: number,
	sha256: string,
	signal?: AbortSignal,
) => Promise<Readonly<SoundscaperDesktopProjectLibraryFileSnapshot>>;

interface RangeAuthentication {
	readonly requested: Readonly<SoundscaperDesktopProjectLibraryFileSnapshot>;
	readonly controller: AbortController;
	readonly result: Promise<Readonly<SoundscaperDesktopProjectLibraryFileSnapshot>>;
	readers: number;
}

/** Reuses a bounded authenticated snapshot while checking file identity for every range. */
export class SoundscaperDesktopProjectLibraryFileRangeReader {
	readonly #snapshots = new Map<string, Readonly<SoundscaperDesktopProjectLibraryFileSnapshot>>();
	readonly #authentications = new Map<string, RangeAuthentication>();
	readonly #verify: SoundscaperDesktopProjectLibraryFileVerifier | undefined;

	constructor(verify?: SoundscaperDesktopProjectLibraryFileVerifier) {
		this.#verify = verify;
	}

	async read(
		libraryRoot: string,
		relativeFile: string,
		byteLength: number,
		sha256: string,
		offset: number,
		length: number,
		signal?: AbortSignal,
	): Promise<Uint8Array> {
		const path = scopedSoundscaperProjectLibraryPath(libraryRoot, relativeFile);
		if (!isSafeIntegerInRange(offset, 0) || !isSafeIntegerInRange(length, 1)
			|| offset >= byteLength || length > byteLength - offset) {
			throw new RangeError('Soundscaper desktop baseline body read leaves its immutable file range');
		}
		signal?.throwIfAborted();
		let snapshot: Readonly<SoundscaperDesktopProjectLibraryFileSnapshot>;
		let handle: FileHandle;
		try {
			const entry = await lstat(path);
			const cached = this.#snapshots.get(path);
			let inspected: Stats | undefined;
			if (!cached || cached.byteLength !== byteLength || cached.sha256 !== sha256 || !sameFileSnapshot(cached, entry)) {
				snapshot = await this.#authenticate(path, entry, byteLength, sha256, signal);
			} else {
				snapshot = cached;
				inspected = entry;
				this.#snapshots.delete(path);
				this.#snapshots.set(path, snapshot);
			}
			handle = await openRegular(path, signal, inspected);
		} catch (error) {
			rethrowImmutableReadFailure(error, path, signal);
		}
		try {
			const opened = await handle.stat();
			if (!sameFileSnapshot(snapshot, opened)) {
				this.#forget(path, snapshot);
				throw new Error('Soundscaper desktop baseline immutable file identity changed before bounded read');
			}
			const bytes = new Uint8Array(length);
			let written = 0;
			while (written < bytes.byteLength) {
				signal?.throwIfAborted();
				const result = await handle.read(bytes, written, bytes.byteLength - written, offset + written);
				signal?.throwIfAborted();
				if (result.bytesRead <= 0) throw new Error('Soundscaper desktop baseline body ended during bounded read');
				written += result.bytesRead;
			}
			if (!sameFileSnapshot(snapshot, await handle.stat())) {
				this.#forget(path, snapshot);
				throw new Error('Soundscaper desktop baseline immutable file identity changed during bounded read');
			}
			signal?.throwIfAborted();
			return bytes;
		} finally {
			await handle.close();
		}
	}

	async #authenticate(path: string, entry: Stats, byteLength: number, sha256: string, signal?: AbortSignal) {
		signal?.throwIfAborted();
		const active = this.#authentications.get(path);
		if (active && !active.controller.signal.aborted && active.requested.sha256 === sha256
			&& active.requested.byteLength === byteLength && sameFileSnapshot(active.requested, entry)) {
			return this.#joinAuthentication(active, signal);
		}
		const previous = this.#snapshots.get(path);
		const controller = new AbortController();
		const pending: RangeAuthentication = {
			requested: fileSnapshot(entry, byteLength, sha256),
			controller, readers: 0,
			result: Promise.resolve().then(async () => {
				try {
					controller.signal.throwIfAborted();
					const snapshot = this.#verify
						? await this.#verify(path, byteLength, sha256, controller.signal)
						: (await inspectSoundscaperDesktopProjectLibraryFile(path, byteLength, sha256, controller.signal, { entry })).snapshot;
					controller.signal.throwIfAborted();
					const latest = this.#authentications.get(path);
					const matchesLatest = !latest || (latest.requested.sha256 === snapshot.sha256
						&& latest.requested.byteLength === snapshot.byteLength && sameFileSnapshot(latest.requested, snapshot));
					if (latest === pending || (matchesLatest && this.#snapshots.get(path) === previous)) this.#remember(path, snapshot);
					return snapshot;
				} finally {
					if (this.#authentications.get(path) === pending) this.#authentications.delete(path);
				}
			}),
		};
		this.#authentications.set(path, pending);
		return this.#joinAuthentication(pending, signal);
	}

	async #joinAuthentication(pending: RangeAuthentication, signal?: AbortSignal) {
		pending.readers += 1;
		try {
			return await raceAbortablePromise(pending.result, signal);
		} finally {
			pending.readers -= 1;
			if (pending.readers === 0 && signal?.aborted) pending.controller.abort(signal.reason);
		}
	}

	#forget(path: string, snapshot: Readonly<SoundscaperDesktopProjectLibraryFileSnapshot>): void {
		if (this.#snapshots.get(path) === snapshot) this.#snapshots.delete(path);
	}

	#remember(path: string, snapshot: Readonly<SoundscaperDesktopProjectLibraryFileSnapshot>): void {
		this.#snapshots.delete(path);
		this.#snapshots.set(path, snapshot);
		while (this.#snapshots.size > MAXIMUM_VERIFIED_RANGE_FILES) {
			const oldest = this.#snapshots.keys().next().value;
			if (oldest === undefined) break;
			this.#snapshots.delete(oldest);
		}
	}
}

export async function readSoundscaperDesktopProjectLibraryFile(
	libraryRoot: string,
	relativeFile: string,
	byteLength: number,
	sha256: string,
	signal?: AbortSignal,
): Promise<Uint8Array> {
	const path = scopedSoundscaperProjectLibraryPath(libraryRoot, relativeFile);
	const { collected } = await inspectSoundscaperDesktopProjectLibraryFile(path, byteLength, sha256, signal, { collect: true });
	return collected!;
}

/** Preserves proof of the exact file bytes for a native bundle without exposing mutable bytes. */
export async function readSoundscaperDesktopProjectLibraryDocument(
	libraryRoot: string,
	relativeFile: string,
	expected: Readonly<VerifiedProjectDocument>,
	signal?: AbortSignal,
	previous?: object,
): Promise<object> {
	const { text, byteLength, sha256 } = expected;
	const path = scopedSoundscaperProjectLibraryPath(libraryRoot, relativeFile);
	try {
		const proof = previous && projectDocuments.get(previous);
		if (previous && proof?.byteLength === byteLength && proof.sha256 === sha256 && proof.text === text) {
			// The same strictly decoded text still needs fresh verification of the on-disk bytes.
			await inspectSoundscaperDesktopProjectLibraryFile(path, byteLength, sha256, signal, {});
			return previous;
		}
		const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
		let offset = 0;
		let matches = true;
		let decodeError: unknown;
		const compare = (decoded: string): void => {
			matches &&= text.startsWith(decoded, offset);
			offset += decoded.length;
		};
		await inspectSoundscaperDesktopProjectLibraryFile(path, byteLength, sha256, signal, {
			onChunk(chunk) {
				if (decodeError !== undefined) return;
				try { compare(decoder.decode(chunk, { stream: true })); }
				catch (error) { decodeError = error; }
			},
		});
		// Give file integrity failures priority over diagnostics from decoding its bytes.
		if (decodeError !== undefined) throw decodeError;
		compare(decoder.decode());
		if (!matches || offset !== text.length) {
			throw new Error('Soundscaper desktop baseline project file disagrees with its immutable revision');
		}
		const evidence = Object.freeze({});
		projectDocuments.set(evidence, { text, byteLength, sha256 });
		return evidence;
	} catch (error) {
		rethrowImmutableReadFailure(error, path, signal);
	}
}

export function resolveSoundscaperDesktopProjectLibraryDocument(
	value: unknown, byteLength: number, sha256: string,
): string | undefined {
	if (!value || typeof value !== 'object') return undefined;
	const document = projectDocuments.get(value);
	if (document?.byteLength === byteLength && document.sha256 === sha256) return document.text;
	return undefined;
}

export async function verifySoundscaperDesktopProjectLibraryFile(
	path: string,
	byteLength: number,
	sha256: string,
	signal?: AbortSignal,
	previous?: Readonly<SoundscaperDesktopProjectLibraryFileSnapshot>,
): Promise<Readonly<SoundscaperDesktopProjectLibraryFileSnapshot>> {
	const { snapshot } = await inspectSoundscaperDesktopProjectLibraryFile(path, byteLength, sha256, signal, { previous });
	return snapshot;
}

export async function syncAuthenticatedSoundscaperProjectLibraryFile(
	path: string,
	snapshot: Readonly<SoundscaperDesktopProjectLibraryFileSnapshot>,
	signal?: AbortSignal,
): Promise<void> {
	const handle = await openRegular(path, signal, undefined, fileConstants.O_RDWR);
	try {
		if (!sameFileSnapshot(snapshot, await handle.stat())) {
			throw new Error('Soundscaper desktop baseline copied file changed before synchronization');
		}
		await handle.sync();
		if (!sameFileSnapshot(snapshot, await handle.stat())) {
			throw new Error('Soundscaper desktop baseline copied file changed during synchronization');
		}
		signal?.throwIfAborted();
	} finally {
		await handle.close();
	}
}

async function inspectSoundscaperDesktopProjectLibraryFile(
	path: string, byteLength: number, sha256: string, signal: AbortSignal | undefined,
	{ collect = false, entry, previous, onChunk }: FileInspectionOptions,
) {
	const handle = await openRegular(path, signal, entry);
	let scratch: Uint8Array | undefined;
	try {
		const before = await handle.stat();
		if (!before.isFile() || before.size !== byteLength) {
			throw new Error('Soundscaper desktop baseline immutable file byte length changed');
		}
		if (entry && !sameFileSnapshot(entry, before)) {
			throw new Error('Soundscaper desktop baseline immutable file failed SHA-256 snapshot verification');
		}
		if (!collect && !onChunk && previous?.byteLength === byteLength && previous.sha256 === sha256
			&& sameFileSnapshot(previous, before)) {
			signal?.throwIfAborted();
			return { snapshot: previous, collected: null };
		}
		const hash = createHash('sha256');
		if (!collect) {
			const capacity = Math.min(READ_CHUNK_BYTES, byteLength);
			if (idleVerificationBuffer && idleVerificationBuffer.byteLength >= capacity) {
				scratch = idleVerificationBuffer;
				idleVerificationBuffer = undefined;
			} else scratch = new Uint8Array(capacity);
		}
		const bytes = scratch ?? new Uint8Array(byteLength);
		let offset = 0;
		while (offset < byteLength) {
			signal?.throwIfAborted();
			const count = Math.min(READ_CHUNK_BYTES, byteLength - offset);
			const writeOffset = collect ? offset : 0;
			const result = await handle.read(bytes, writeOffset, count, offset);
			signal?.throwIfAborted();
			if (result.bytesRead <= 0) {
				throw new Error('Soundscaper desktop baseline immutable file ended during verification');
			}
			const chunk = bytes.subarray(writeOffset, writeOffset + result.bytesRead);
			hash.update(chunk);
			onChunk?.(chunk);
			offset += result.bytesRead;
		}
		const after = await handle.stat();
		if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size
			|| before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs
			|| hash.digest('hex') !== sha256) {
			throw new Error('Soundscaper desktop baseline immutable file failed SHA-256 snapshot verification');
		}
		signal?.throwIfAborted();
		return { snapshot: fileSnapshot(after, byteLength, sha256), collected: collect ? bytes : null };
	} finally {
		if (scratch && scratch.byteLength > (idleVerificationBuffer?.byteLength ?? 0)) idleVerificationBuffer = scratch;
		await handle.close();
	}
}

function fileSnapshot(
	stat: Stats,
	byteLength: number,
	sha256: string,
): Readonly<SoundscaperDesktopProjectLibraryFileSnapshot> {
	return Object.freeze({
		dev: stat.dev,
		ino: stat.ino,
		size: stat.size,
		mtimeMs: stat.mtimeMs,
		ctimeMs: stat.ctimeMs,
		byteLength,
		sha256,
	});
}

function sameFileSnapshot(
	snapshot: Readonly<SoundscaperDesktopProjectLibraryFileSnapshot> | Stats,
	stat: Pick<Stats, 'dev' | 'ino' | 'size' | 'mtimeMs' | 'ctimeMs'>,
): boolean {
	return snapshot.dev === stat.dev && snapshot.ino === stat.ino && snapshot.size === stat.size
		&& snapshot.mtimeMs === stat.mtimeMs && snapshot.ctimeMs === stat.ctimeMs;
}

function rethrowImmutableReadFailure(error: unknown, path: string, signal: AbortSignal | undefined): never {
	signal?.throwIfAborted();
	if (error instanceof Error && 'code' in error && error.code === 'ENOENT' && 'path' in error && error.path === path) {
		throw new Error('Soundscaper desktop baseline immutable file is missing', { cause: error });
	}
	throw error;
}

async function openRegular(
	path: string, signal?: AbortSignal, inspected?: Stats, access: number = fileConstants.O_RDONLY,
): Promise<FileHandle> {
	return retrySoundscaperProjectReadOpen(async () => {
		const entry = inspected ?? await lstat(path);
		inspected = undefined;
		if (!entry.isFile() || entry.isSymbolicLink()) {
			throw new TypeError('Soundscaper desktop baseline publication body is not a regular file');
		}
		signal?.throwIfAborted();
		return open(path, access
			| (process.platform === 'win32' ? 0 : fileConstants.O_NOFOLLOW));
	}, process.platform, signal);
}

/** Give short-lived descriptor pressure on Windows time to clear before an idempotent read. */
export async function retrySoundscaperProjectReadOpen<T>(
	operation: () => Promise<T>, platform: NodeJS.Platform = process.platform, signal?: AbortSignal,
): Promise<T> {
	signal?.throwIfAborted();
	for (const delay of [10, 30, 90]) {
		try { return await operation(); }
		catch (error) {
			if (platform !== 'win32' || (error as NodeJS.ErrnoException | undefined)?.code !== 'EMFILE') throw error;
			await setTimeout(delay, undefined, { signal });
			signal?.throwIfAborted();
		}
	}
	return operation();
}

export function scopedSoundscaperProjectLibraryPath(root: string, relativeFile: string): string {
	if (!isNonEmptyString(relativeFile) || relativeFile.includes('\0')
		|| isAbsolute(relativeFile) || relativeFile.split('/').some((part) => !part || part === '.' || part === '..')) {
		throw new TypeError('Soundscaper desktop baseline publication relative path is invalid');
	}
	const candidate = resolve(root, ...relativeFile.split('/'));
	const child = relative(resolve(root), candidate);
	if (!child || child === '..' || child.startsWith(`..${sep}`) || isAbsolute(child)) {
		throw new TypeError('Soundscaper desktop baseline publication path leaves its library root');
	}
	return candidate;
}
