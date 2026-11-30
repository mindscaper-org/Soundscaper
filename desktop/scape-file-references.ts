/* SPDX-License-Identifier: AGPL-3.0-only */
import { randomBytes, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute } from 'node:path';
import { exactOriginalFileIdentity, type ExactOriginalFileIdentity } from './original-file-identity.ts';

interface Reference {
	readonly id: string;
	readonly path: string;
}

interface Registry {
	readonly files: readonly Reference[];
	readonly recent: readonly string[];
}

export interface ResolvedScapeFile {
	readonly path: string;
	readonly version: string;
	readonly identity: ExactOriginalFileIdentity;
}

function versionFor(details: ExactOriginalFileIdentity): string {
	return [details.dev, details.ino, details.size, details.mtimeNs, details.ctimeNs].join('.');
}

const MAX_RECENT = 20;
const MAX_REFERENCES = 16384;
const isScapePath = (path: string) => isAbsolute(path) && /\.(?:sscape|fscape|liscape|scape)$/iu.test(path);
const isMissing = (error: unknown) => ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');

/** Main-owned file locations persist separately from temporary project documents. */
export class ScapeFileReferences {
	#state: Promise<Registry> | null = null;
	#tail: Promise<unknown> = Promise.resolve();

	constructor(readonly filePath: string) {
	}

	async remember(path: string, recent: boolean, expected?: ExactOriginalFileIdentity): Promise<string> {
		if (!isScapePath(path) || path.includes('\0')) throw new TypeError('A Scape file selection is required.');
		const canonical = await realpath(path);
		if (expected && (await this.#readFile(canonical))?.version !== versionFor(expected)) {
			throw new DOMException('The selected Scape file changed before it was remembered.', 'AbortError');
		}
		if (!isScapePath(canonical)) throw new TypeError('A Scape file selection is required.');
		return await this.#update(state => {
			const existing = state.files.find(file => file.path === canonical);
			if (!existing && state.files.length >= MAX_REFERENCES) throw new RangeError('Scape file reference limit reached.');
			const id = existing?.id ?? randomBytes(24).toString('hex');
			return [{ files: existing ? state.files : [...state.files, { id, path: canonical }],
				recent: recent ? [id, ...state.recent.filter(value => value !== id)].slice(0, MAX_RECENT) : state.recent }, id];
		});
	}

	async seedRecent(paths: readonly string[]): Promise<void> {
		const existing = await lstat(this.filePath).catch(error => {
			if (isMissing(error)) return null;
			throw error;
		});
		if (existing) return;
		const files = [...new Set(paths)].filter(isScapePath).slice(0, MAX_RECENT)
			.map(path => ({ id: randomBytes(24).toString('hex'), path }));
		if (files.length) await this.#update(state => [
			state.files.length ? state : { files, recent: files.map(file => file.id) }, undefined,
		]);
	}

	async recent(): Promise<readonly { id: string; title: string }[]> {
		const state = await this.#current();
		const files = new Map(state.files.map(file => [file.id, file]));
		return state.recent.flatMap(id => {
			const file = files.get(id);
			return file ? [{ id, title: fileDisplayName(file.path) }] : [];
		});
	}

	async clearRecent(): Promise<void> {
		await this.#update(state => [{ ...state, recent: [] }, undefined]);
	}

	async resolve(id: string): Promise<ResolvedScapeFile | null> {
		const reference = (await this.#current()).files.find(file => file.id === id);
		return reference ? await this.#readFile(reference.path) : null;
	}

	async #readFile(path: string): Promise<ResolvedScapeFile | null> {
		try {
			const details = await lstat(path, { bigint: true });
			if (!details.isFile() || await realpath(path) !== path) return null;
			const identity = exactOriginalFileIdentity(details);
			return { path, identity, version: versionFor(identity) };
		} catch (error) {
			if (isMissing(error)) return null;
			throw new Error('Could not access the saved Scape file.', { cause: error });
		}
	}

	async #current(): Promise<Registry> {
		await this.#tail.catch(() => undefined);
		return await (this.#state ??= this.#load());
	}

	#update<Result>(transform: (state: Registry) => readonly [Registry, Result]): Promise<Result> {
		const task = this.#tail.catch(() => undefined).then(async () => {
			const current = await (this.#state ??= this.#load());
			const [next, result] = transform(current);
			if (next.files === current.files && equalList(next.recent, current.recent)) return result;
			await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 });
			const temporary = `${this.filePath}.${randomUUID()}.tmp`;
			try {
				await writeFile(temporary, JSON.stringify(next), { flag: 'wx', mode: 0o600 });
				await rename(temporary, this.filePath);
			} finally {
				await rm(temporary, { force: true }).catch(() => undefined);
			}
			this.#state = Promise.resolve(next);
			return result;
		});
		this.#tail = task;
		return task;
	}

	async #load(): Promise<Registry> {
		try {
			const value = JSON.parse(await readFile(this.filePath, 'utf8')) as Partial<Registry>;
			if (!Array.isArray(value?.files) || !Array.isArray(value.recent)) return { files: [], recent: [] };
			const files = value.files.slice(0, MAX_REFERENCES).filter(row => row && typeof row.id === 'string'
				&& /^[a-f0-9]{48}$/u.test(row.id) && typeof row.path === 'string' && !row.path.includes('\0') && isScapePath(row.path));
			const ids = new Set(files.map(file => file.id));
			return { files, recent: [...new Set(value.recent.filter(id => ids.has(id)))].slice(0, MAX_RECENT) };
		} catch (error) {
			if (isMissing(error) || error instanceof SyntaxError) return { files: [], recent: [] };
			throw error;
		}
	}
}

function equalList(left: readonly string[], right: readonly string[]): boolean {
	return left.length === right.length && left.every((value, index) => value === right[index]);
}

function fileDisplayName(path: string): string {
	return Array.from(basename(path), character => {
		const code = character.charCodeAt(0);
		return code < 32 || code === 127 ? '_' : character;
	}).join('').slice(0, 255);
}
