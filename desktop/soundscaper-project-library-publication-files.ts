/* SPDX-License-Identifier: AGPL-3.0-only */

import { createHash } from 'node:crypto';
import { constants as fileConstants, type Stats } from 'node:fs';
import {
	copyFile,
	link,
	lstat,
	mkdir,
	open,
	unlink,
	type FileHandle,
} from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import type { SoundscaperDesktopProjectLibraryPaths } from './soundscaper-project-library-contract.ts';
import {
	scopedSoundscaperProjectLibraryPath,
	syncAuthenticatedSoundscaperProjectLibraryFile,
	verifySoundscaperDesktopProjectLibraryFile,
	type SoundscaperDesktopProjectLibraryFileSnapshot,
} from './soundscaper-project-library-immutable-files.ts';
import { freezeRelativeFileForSoundscaperDesktopLibraryBinding } from './soundscaper-project-library-media-binding.ts';
import {
	MAXIMUM_SOUNDSCAPER_TRANSFER_CHUNK_BYTES,
} from './soundscaper-project-library-transfer-contract.ts';
import {
	takeSoundscaperDesktopPlannedDocumentBytes,
	type SoundscaperDesktopProjectLibraryPublicationPlan,
} from './soundscaper-project-library-publication-contract.ts';
import { resolveSoundscaperDesktopAdmittedPublicationChunk, type SoundscaperDesktopPublicationChunk } from './soundscaper-project-library-publication-transport.ts';
import type { SoundscaperDesktopProjectLibraryTransferBody } from './soundscaper-project-library-transfer-contract.ts';

export interface SoundscaperDesktopProjectLibraryPublicationStage {
	readonly role: 'project' | 'body';
	readonly bodyId: string | null;
	readonly stageRelativeFile: string;
	readonly finalRelativeFile: string;
	readonly byteLength: number;
	readonly sha256: string;
}

export type SoundscaperDesktopProjectLibraryPublicationSnapshots =
	ReadonlyMap<string, Readonly<SoundscaperDesktopProjectLibraryFileSnapshot>>;

interface AdmittedPublicationBody {
	readonly relativeFile: string;
	readonly snapshot: Readonly<SoundscaperDesktopProjectLibraryFileSnapshot>;
}

export type SoundscaperDesktopProjectLibraryPublicationReusedBodies =
	ReadonlySet<number> | ReadonlyMap<number, AdmittedPublicationBody>;

interface MaterializationOptions {
	readonly linkFile?: typeof link | undefined;
	readonly previous?: SoundscaperDesktopProjectLibraryPublicationSnapshots | undefined;
	readonly preserveStages?: boolean;
	readonly signal?: AbortSignal | undefined;
}

/** Verify immutable files before telling a renderer which bodies to upload. */
export async function admitSoundscaperDesktopProjectLibraryPublicationBodies(
	paths: Readonly<SoundscaperDesktopProjectLibraryPaths>,
	bodies: readonly Readonly<SoundscaperDesktopProjectLibraryTransferBody>[],
	signal?: AbortSignal,
): Promise<Readonly<{
	requiredBodyIndexes: readonly number[];
	reusedBodies: ReadonlyMap<number, AdmittedPublicationBody>;
}>> {
	throwIfAborted(signal);
	// Document staging checks these directories even when there are no media files to admit.
	if (bodies.length > 0) await ensureScopedRoots(paths);
	const required: number[] = [];
	const reusedBodies = new Map<number, AdmittedPublicationBody>();
	for (const [index, body] of bodies.entries()) {
		throwIfAborted(signal);
		const relativeFile = `media/${freezeRelativeFileForSoundscaperDesktopLibraryBinding(body.bindingId)}`;
		const finalPath = scopedSoundscaperProjectLibraryPath(paths.libraryRoot, relativeFile);
		await ensureRealDirectory(resolve(paths.managedMediaRoot, 'freeze'));
		await ensureRealDirectory(dirname(finalPath));
		try {
			const snapshot = await verifySoundscaperDesktopProjectLibraryFile(finalPath, body.byteLength, body.sha256, signal);
			reusedBodies.set(index, Object.freeze({ relativeFile, snapshot }));
		} catch (error) {
			if (errorCode(error) !== 'ENOENT') throw error;
			required.push(index);
		}
	}
	return Object.freeze({ requiredBodyIndexes: Object.freeze(required), reusedBodies });
}

export async function stageSoundscaperDesktopProjectLibraryPublication(
	paths: Readonly<SoundscaperDesktopProjectLibraryPaths>,
	transactionId: string,
	plan: Readonly<SoundscaperDesktopProjectLibraryPublicationPlan>,
	signal?: AbortSignal,
	reusedBodies: SoundscaperDesktopProjectLibraryPublicationReusedBodies = new Set(),
	linkFile: typeof link = link,
): Promise<readonly Readonly<SoundscaperDesktopProjectLibraryPublicationStage>[]> {
	throwIfAborted(signal);
	await ensureScopedRoots(paths);
	const stages: SoundscaperDesktopProjectLibraryPublicationStage[] = [];
	const ownedStages: SoundscaperDesktopProjectLibraryPublicationStage[] = [];
	const openStage = async (stage: SoundscaperDesktopProjectLibraryPublicationStage): Promise<FileHandle> => {
		const handle = await createStageHandle(paths.libraryRoot, stage.stageRelativeFile);
		ownedStages.push(stage);
		return handle;
	};
	try {
		const projectBytes = takeSoundscaperDesktopPlannedDocumentBytes(plan) ?? new TextEncoder().encode(plan.document);
		const projectStage = stageDescriptor(
			transactionId,
			0,
			'project',
			null,
			`projects/${plan.projectRelativeFile}`,
			projectBytes.byteLength,
			plan.bundle.project.sha256,
		);
		stages.push(projectStage);
		await writeStaticStage(await openStage(projectStage), paths.libraryRoot, projectStage, projectBytes, signal);
		for (const [index, body] of plan.bodies.entries()) {
			throwIfAborted(signal);
			const stage = stageDescriptor(
				transactionId,
				index + 1,
				'body',
				body.bodyId,
				`media/${body.mediaRelativeFile}`,
				body.descriptor.byteLength,
				body.descriptor.sha256,
			);
			stages.push(stage);
			if (reusedBodies.has(index)) {
				const finalPath = scopedSoundscaperProjectLibraryPath(paths.libraryRoot, stage.finalRelativeFile);
				const stagePath = scopedSoundscaperProjectLibraryPath(paths.libraryRoot, stage.stageRelativeFile);
				await ensureRealDirectory(resolve(paths.managedMediaRoot, 'freeze'));
				await ensureRealDirectory(dirname(finalPath));
				const admitted = 'get' in reusedBodies ? reusedBodies.get(index) : undefined;
				const authenticated = await verifySoundscaperDesktopProjectLibraryFile(
					finalPath, stage.byteLength, stage.sha256, signal,
					admitted?.relativeFile === stage.finalRelativeFile ? admitted.snapshot : undefined,
				);
				try {
					await linkFile(finalPath, stagePath);
					ownedStages.push(stage);
					await verifySoundscaperDesktopProjectLibraryFile(stagePath, stage.byteLength, stage.sha256, signal);
				} catch (error) {
					if (!hardLinkUnavailable(error) || await statIfPresent(stagePath)) throw error;
					// Recovery can use the verified final file directly when this filesystem
					// cannot create a second directory entry for the immutable body.
					await verifySoundscaperDesktopProjectLibraryFile(
						finalPath, stage.byteLength, stage.sha256, signal, authenticated,
					);
				}
			} else await writeStreamStage(await openStage(stage), stage, body.chunks, signal);
		}
		return Object.freeze(stages.map((stage) => Object.freeze(stage)));
	} catch (error) {
		try {
			await cleanupSoundscaperDesktopProjectLibraryStages(paths.libraryRoot, ownedStages);
		} catch (cleanupError) {
			throw new AggregateError([error, cleanupError], 'Soundscaper publication staging and cleanup failed', { cause: cleanupError });
		}
		throw error;
	}
}

export async function materializeSoundscaperDesktopProjectLibraryPublication(
	libraryRoot: string,
	stages: readonly Readonly<SoundscaperDesktopProjectLibraryPublicationStage>[],
	{ linkFile = link, previous: priorSnapshots, preserveStages = false, signal }: MaterializationOptions = {},
): Promise<SoundscaperDesktopProjectLibraryPublicationSnapshots> {
	const snapshots = new Map<string, Readonly<SoundscaperDesktopProjectLibraryFileSnapshot>>();
	for (const stage of stages) {
		throwIfAborted(signal);
		const stagePath = scopedSoundscaperProjectLibraryPath(libraryRoot, stage.stageRelativeFile);
		const finalPath = scopedSoundscaperProjectLibraryPath(libraryRoot, stage.finalRelativeFile);
		await ensureRealDirectory(dirname(finalPath));
		let foundFinal = Boolean(await statIfPresent(finalPath));
		let copied = false;
		if (!foundFinal) {
			if (!await statIfPresent(stagePath)) {
				throw new Error(`Soundscaper desktop baseline publication stage is missing: ${stage.stageRelativeFile}`);
			}
			try {
				await linkFile(stagePath, finalPath);
			} catch (error) {
				if (hardLinkUnavailable(error)) {
					try {
						await copyFile(stagePath, finalPath, fileConstants.COPYFILE_EXCL);
						copied = true;
					} catch (copyError) {
						if (errorCode(copyError) !== 'EEXIST') throw copyError;
						foundFinal = true;
					}
				} else if (errorCode(error) === 'EEXIST') foundFinal = true;
				else throw error;
			}
		}
		const previous = priorSnapshots?.get(stage.finalRelativeFile);
		const authenticated = await verifySoundscaperDesktopProjectLibraryFile(
			finalPath,
			stage.byteLength,
			stage.sha256,
			signal,
			previous,
		);
		const retained = foundFinal && authenticated !== previous ? await statIfPresent(stagePath) : null;
		if (copied || (retained?.isFile() && (retained.dev !== authenticated.dev || retained.ino !== authenticated.ino))) {
			await syncAuthenticatedSoundscaperProjectLibraryFile(finalPath, authenticated, signal);
		}
		// Retaining the staged link keeps the final inode's change time stable until settlement.
		if (!preserveStages) await unlinkIfPresent(stagePath);
		snapshots.set(stage.finalRelativeFile, authenticated);
	}
	return snapshots;
}

export async function cleanupSoundscaperDesktopProjectLibraryStages(
	libraryRoot: string,
	stages: readonly Readonly<SoundscaperDesktopProjectLibraryPublicationStage>[],
): Promise<void> {
	const failures: unknown[] = [];
	for (const stage of stages) {
		try { await unlinkIfPresent(scopedSoundscaperProjectLibraryPath(libraryRoot, stage.stageRelativeFile)); }
		catch (error) { failures.push(error); }
	}
	if (failures.length === 1) throw failures[0];
	if (failures.length > 1) throw new AggregateError(failures, 'Soundscaper desktop baseline stage cleanup failed');
}

function stageDescriptor(
	transactionId: string,
	index: number,
	role: 'project' | 'body',
	bodyId: string | null,
	finalRelativeFile: string,
	byteLength: number,
	sha256: string,
): SoundscaperDesktopProjectLibraryPublicationStage {
	return {
		role,
		bodyId,
		stageRelativeFile: `stage/${transactionId}-${String(index).padStart(4, '0')}.stage`,
		finalRelativeFile,
		byteLength,
		sha256,
	};
}

async function writeStaticStage(
	handle: FileHandle,
	libraryRoot: string,
	stage: SoundscaperDesktopProjectLibraryPublicationStage,
	bytes: Uint8Array,
	signal?: AbortSignal,
): Promise<void> {
	try {
		throwIfAborted(signal);
		await writeExactly(handle, bytes, 0, signal);
		await handle.sync();
	} finally { await handle.close(); }
	await verifySoundscaperDesktopProjectLibraryFile(
		scopedSoundscaperProjectLibraryPath(libraryRoot, stage.stageRelativeFile), stage.byteLength, stage.sha256, signal,
	);
}

async function writeStreamStage(
	handle: FileHandle,
	stage: SoundscaperDesktopProjectLibraryPublicationStage,
	chunks: AsyncIterable<SoundscaperDesktopPublicationChunk>,
	signal?: AbortSignal,
): Promise<void> {
	const hash = createHash('sha256');
	let offset = 0;
	try {
		for await (const value of chunks) {
			throwIfAborted(signal);
			const admitted = resolveSoundscaperDesktopAdmittedPublicationChunk(value);
			const chunk = admitted ?? value;
			if (!(chunk instanceof Uint8Array) || chunk.byteLength < 1
				|| chunk.byteLength > MAXIMUM_SOUNDSCAPER_TRANSFER_CHUNK_BYTES) {
				throw new RangeError('Soundscaper desktop baseline publication chunk is invalid');
			}
			if (chunk.byteLength > stage.byteLength - offset) {
				throw new RangeError('Soundscaper desktop baseline publication body exceeds its declared byte length');
			}
			const bytes = admitted ?? Uint8Array.from(chunk);
			await writeExactly(handle, bytes, offset, signal);
			hash.update(bytes);
			offset += bytes.byteLength;
		}
		if (offset !== stage.byteLength || hash.digest('hex') !== stage.sha256) {
			throw new Error('Soundscaper desktop baseline publication body failed declared SHA-256 integrity');
		}
		await handle.sync();
	} finally { await handle.close(); }
}

async function ensureScopedRoots(paths: Readonly<SoundscaperDesktopProjectLibraryPaths>): Promise<void> {
	await ensureRealDirectory(paths.libraryRoot);
	await ensureRealDirectory(paths.projectsRoot);
	await ensureRealDirectory(paths.managedMediaRoot);
	await ensureRealDirectory(resolve(paths.libraryRoot, 'stage'));
}

async function ensureRealDirectory(path: string): Promise<void> {
	let stat = await statIfPresent(path);
	if (stat === null) {
		await mkdir(path, { recursive: true, mode: 0o700 });
		stat = await lstat(path);
	}
	if (!stat.isDirectory() || stat.isSymbolicLink()) {
		throw new TypeError('Soundscaper desktop baseline publication scope contains a non-directory');
	}
}

async function createStageHandle(libraryRoot: string, relativeFile: string): Promise<FileHandle> {
	const path = scopedSoundscaperProjectLibraryPath(libraryRoot, relativeFile);
	await ensureRealDirectory(dirname(path));
	return open(path, fileConstants.O_CREAT | fileConstants.O_EXCL | fileConstants.O_WRONLY
		| (process.platform === 'win32' ? 0 : fileConstants.O_NOFOLLOW), 0o600);
}

async function writeExactly(
	handle: FileHandle,
	bytes: Uint8Array,
	position: number,
	signal?: AbortSignal,
): Promise<void> {
	let offset = 0;
	while (offset < bytes.byteLength) {
		throwIfAborted(signal);
		const result = await handle.write(bytes, offset, bytes.byteLength - offset, position + offset);
		throwIfAborted(signal);
		if (result.bytesWritten <= 0) throw new Error('Soundscaper desktop baseline stage write made no progress');
		offset += result.bytesWritten;
	}
}

async function statIfPresent(path: string): Promise<Stats | null> {
	try { return await lstat(path); }
	catch (error) { if (errorCode(error) === 'ENOENT') return null; throw error; }
}

async function unlinkIfPresent(path: string): Promise<void> {
	try { await unlink(path); }
	catch (error) { if (errorCode(error) !== 'ENOENT') throw error; }
}

function errorCode(error: unknown): string | null {
	return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
		? error.code
		: null;
}

function hardLinkUnavailable(error: unknown): boolean {
	return ['EXDEV', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM', 'EMLINK'].includes(errorCode(error) ?? '');
}

function throwIfAborted(signal?: AbortSignal): void {
	signal?.throwIfAborted();
}
