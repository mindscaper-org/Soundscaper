/* SPDX-License-Identifier: AGPL-3.0-only */

import { execFile } from 'node:child_process';
import { constants, createWriteStream } from 'node:fs';
import { link, lstat, mkdir, mkdtemp, open, rename, rm, stat, statfs, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { readBoundedRegularFile } from './bounded-regular-file.ts';
import { appleDoubleSd2Resource, parseSd2Resource, SD2_MAXIMUM_AUDIO_BYTES, SD2_MAXIMUM_RESOURCE_BYTES } from './sd2-resource.ts';

const run = promisify(execFile);

interface Sd2FilesOptions {
	readonly scratchRoot: string;
	readonly getExecutable: () => Promise<string>;
}

export function createDesktopSd2Files({ scratchRoot, getExecutable }: Sd2FilesOptions) {
	let importActive = false;
	async function convert(directory: string, command: readonly string[], assertCurrent: () => void) {
		const executable = await getExecutable();
		assertCurrent();
		try {
			await run(executable, command, {
				cwd: directory, timeout: 3_600_000, maxBuffer: 4096, killSignal: 'SIGKILL', windowsHide: true,
				env: process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {},
			});
		} catch (cause) {
			throw new Error('The native Sound Designer II conversion failed.', { cause });
		}
		await getExecutable();
		assertCurrent();
	}
	return Object.freeze({
		async import(path: string, assertCurrent: () => void) {
			if (importActive) throw new Error('Another Sound Designer II import is in progress.');
			importActive = true;
			let directory: string | undefined;
			try {
				const source = await audioFile(path);
				const { bytes, path: forkPath } = await readResource(path);
				const { sampleRate, channelCount, sampleBytes } = parseSd2Resource(bytes);
				if (source.size % (channelCount * sampleBytes)) throw new Error('The Sound Designer II data fork ends in an incomplete frame.');
				await mkdir(scratchRoot, { recursive: true, mode: 0o700 });
				directory = await mkdtemp(join(scratchRoot, 'sd2-read-'));
				const staging = directory;
				assertCurrent();
				await requireStorage(staging, 2 * source.size + 4096);
				await snapshotDataFork(path, join(staging, 'source.pcm'), source, assertCurrent);
				const current = await audioFile(path);
				const currentFork = await readFork(forkPath);
				if (!sameSource(source, current) || !currentFork || !Buffer.from(currentFork).equals(bytes)) {
					throw new Error('The Sound Designer II file changed during import.');
				}
				await convert(staging, ['sd2-import', String(sampleRate), String(channelCount), String(sampleBytes)], assertCurrent);
				await unlink(join(staging, 'source.pcm'));
				const converted = join(staging, 'converted.wav');
				const output = await lstat(converted);
				if (!output.isFile() || output.size <= source.size || output.size > source.size + 4096) {
					throw new Error('The native Sound Designer II import output is invalid.');
				}
				return Object.freeze({
					path: converted, displayName: basename(path),
					dispose: () => removeScratch(staging),
				});
			} catch (error) {
				if (directory) await removeScratch(directory);
				throw error;
			} finally { importActive = false; }
		},
		async assertTarget(target: string) {
			await assertMissing(companionPath(target));
			if (process.platform !== 'darwin') await assertMissing(target);
		},
		async publish(temporary: string, target: string, assertCurrent: () => void) {
			const source = await audioFile(temporary, 4096);
			const directory = await mkdtemp(join(dirname(target), '.sd2-write-'));
			try {
				await requireStorage(directory, source.size + SD2_MAXIMUM_RESOURCE_BYTES);
				await convert(directory, ['sd2-export', relative(directory, temporary)], assertCurrent);
				const converted = join(directory, 'converted.sd2');
				const output = await audioFile(converted);
				const fork = await readResource(converted);
				const geometry = parseSd2Resource(fork.bytes);
				if (output.size >= source.size || output.size % (geometry.sampleBytes * geometry.channelCount)) throw new Error('The native Sound Designer II export output is invalid.');
				await syncFile(converted, source.mode & 0o777);
				const sidecar = companionPath(target);
				await assertMissing(sidecar);
				await unlink(temporary);
				assertCurrent();
				if (fork.path === namedFork(converted)) await rename(converted, target);
				else await publishPair(directory, converted, target, sidecar, fork.bytes, source.mode & 0o777, assertCurrent);
			} finally { await removeScratch(directory); }
		},
	});
}

function namedFork(path: string): string {
	return join(path, '..namedfork', 'rsrc');
}

function companionPath(path: string): string {
	return join(dirname(path), `._${basename(path)}`);
}

async function readResource(path: string): Promise<Readonly<{ path: string; bytes: Uint8Array }>> {
	if (process.platform === 'darwin') {
		const fork = namedFork(path);
		const bytes = await readFork(fork).catch((error: unknown) => {
			if (error && typeof error === 'object' && 'code' in error && ['ENOTDIR', 'ENOTSUP'].includes(String(error.code))) return null;
			throw error;
		});
		if (bytes) return { path: fork, bytes };
	}
	const companion = companionPath(path);
	const bytes = await readFork(companion);
	if (bytes) return { path: companion, bytes };
	const netatalkDirectory = join(dirname(path), '.AppleDouble');
	if ((await lstat(netatalkDirectory).catch(missingPath))?.isDirectory()) {
		const fork = join(netatalkDirectory, basename(path));
		const netatalk = await readFork(fork);
		if (netatalk) return { path: fork, bytes: netatalk };
	}
	throw new Error('The Sound Designer II resource fork is missing. Keep the .sd2 data file and its resource fork together.');
}

async function readFork(path: string): Promise<Uint8Array | null> {
	const result = await readBoundedRegularFile(path, SD2_MAXIMUM_RESOURCE_BYTES, {
		failureMode: 'preserve',
		openFile: (name, flags) => open(name, flags | (constants.O_NONBLOCK ?? 0)),
	});
	if (result.status === 'available') return result.bytes;
	if (result.reason === 'missing') return null;
	throw new Error('The Sound Designer II resource fork is unreadable or exceeds its size limit.');
}

async function audioFile(path: string, overhead = 0) {
	const input = await lstat(path);
	if (!input.isFile() || input.size < 1 || input.size > SD2_MAXIMUM_AUDIO_BYTES + overhead) {
		throw new Error('The Sound Designer II audio data is missing or exceeds its size limit.');
	}
	return input;
}

type SourceIdentity = Awaited<ReturnType<typeof audioFile>>;

function sameSource(left: SourceIdentity, right: SourceIdentity): boolean {
	return left.dev === right.dev && left.ino === right.ino && left.size === right.size
		&& left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
}

async function snapshotDataFork(path: string, staged: string, source: SourceIdentity, assertCurrent: () => void): Promise<void> {
	const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0));
	try {
		const opened = await handle.stat();
		if (!opened.isFile() || !sameSource(source, opened)) throw new Error('The Sound Designer II data fork changed before import.');
		await pipeline(handle.createReadStream({ autoClose: false, start: 0, end: source.size - 1 }),
			async function* (chunks: AsyncIterable<Buffer>) {
				for await (const chunk of chunks) {
					assertCurrent();
					yield chunk;
				}
			}, createWriteStream(staged, { flags: 'wx', mode: 0o600 }));
		if ((await stat(staged)).size !== source.size) throw new Error('The Sound Designer II data fork is incomplete.');
	} finally { await handle.close(); }
}

async function requireStorage(directory: string, bytes: number): Promise<void> {
	const volume = await statfs(directory, { bigint: true });
	if (volume.bavail * volume.bsize < BigInt(bytes)) {
		throw Object.assign(new Error('There is insufficient disk space to convert the Sound Designer II file.'), { code: 'ENOSPC' });
	}
}

async function publishPair(
	directory: string, converted: string, target: string, sidecar: string, resource: Uint8Array, mode: number, assertCurrent: () => void,
): Promise<void> {
	await assertMissing(target);
	const stagedSidecar = join(directory, 'resource');
	await writeFile(stagedSidecar, appleDoubleSd2Resource(resource), { flag: 'wx', mode });
	await syncFile(stagedSidecar, mode);
	const identity = await stat(stagedSidecar);
	assertCurrent();
	await link(stagedSidecar, sidecar);
	try {
		assertCurrent();
		await link(converted, target);
	} catch (error) {
		const current = await lstat(sidecar).catch(missingPath);
		if (current?.dev === identity.dev && current.ino === identity.ino) await unlink(sidecar);
		throw error;
	}
}

async function syncFile(path: string, mode: number): Promise<void> {
	const handle = await open(path, 'r+');
	try {
		if (process.platform !== 'win32') await handle.chmod(mode);
		await handle.sync();
	} finally { await handle.close(); }
}

async function assertMissing(path: string): Promise<void> {
	if (await lstat(path).catch(missingPath)) {
		throw Object.assign(new Error('Choose a new name for this Sound Designer II export. A data file or resource fork already exists.'), {
			code: 'SD2_DESTINATION_EXISTS',
		});
	}
}

function missingPath(error: unknown): null {
	if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return null;
	throw error;
}

async function removeScratch(directory: string): Promise<void> {
	await rm(directory, { recursive: true, force: true, maxRetries: 3 });
}
