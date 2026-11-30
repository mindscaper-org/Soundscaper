/* SPDX-License-Identifier: AGPL-3.0-only */

import { lstat, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
import type { BigIntStats } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { ScapeFileReferences } from './scape-file-references.ts';
import type { OriginalFileOverwriteStore } from './original-file-overwrite.ts';

type Entry = Readonly<{ baseline: string } & ({ path: string; identity: Record<string, string> } | { path: null })>;

/** Paths remain in main; renderer sessions receive only newly minted permissions. */
export class ProjectFileAssociations {
	#entries: Record<string, Entry> = Object.create(null) as Record<string, Entry>;
	#tail: Promise<unknown> = Promise.resolve();
	#archiveDigests = new WeakMap<Entry, Promise<string | null>>();
	readonly references: ScapeFileReferences;
	constructor(readonly filePath: string, readonly originals: OriginalFileOverwriteStore) {
		this.references = new ScapeFileReferences(`${filePath}.references`);
	}
	async load(): Promise<void> {
		try {
			const parsed: unknown = JSON.parse(await readFile(this.filePath, 'utf8'));
			if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
			for (const [id, entry] of Object.entries(parsed)) {
				if (validId(id) && validEntry(entry)) this.#entries[id] = entry;
			}
		} catch (error) { if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
		const saved = Object.values(this.#entries).filter(entry => entry.path !== null);
		saved.sort((left, right) => Number(BigInt(right.identity.mtimeNs!) - BigInt(left.identity.mtimeNs!)));
		await this.references.seedRecent(saved.map(entry => entry.path));
	}
	async remember(projectId: string, originalId: string | null, baseline: string, owner: object): Promise<void> {
		if (!validId(projectId) || !/^[a-f0-9]{64}$/u.test(baseline)) throw new TypeError('Invalid project file association');
		const reference = originalId === null ? { path: null } : this.originals.projectReference(originalId, { owner });
		const entry = { ...reference, baseline };
		const operation = this.#tail.catch(() => undefined).then(async () => {
			const next = { ...this.#entries, [projectId]: entry };
			await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 });
			const temporary = `${this.filePath}.${randomUUID()}.tmp`;
			const handle = await open(temporary, 'wx', 0o600);
			try {
				try { await handle.writeFile(JSON.stringify(next)); } finally { await handle.close(); }
				await rename(temporary, this.filePath);
			} finally { await rm(temporary, { force: true }).catch(() => undefined); }
			this.#entries = next;
		});
		this.#tail = operation;
		await operation;
		if (entry.path !== null) await this.references.remember(entry.path, true);
	}
	/** Hash the exact saved archive; a working copy alone cannot authorize a delivery. */
	async deliveryDigest(projectId: string): Promise<string | null> {
		await this.#tail.catch(() => undefined);
		if (!validId(projectId) || !Object.hasOwn(this.#entries, projectId)) return null;
		const entry = this.#entries[projectId];
		if (!entry || entry.path === null) return null;
		try {
			if (!matchesIdentity(await lstat(entry.path, { bigint: true }), entry.identity)) return null;
			const current = this.#archiveDigests.get(entry) ?? hashArchive(entry.path, entry.identity);
			this.#archiveDigests.set(entry, current);
			const digest = await current;
			if (this.#entries[projectId] !== entry) return null;
			return digest;
		} catch (error) {
			this.#archiveDigests.delete(entry);
			if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return null;
			throw error;
		}
	}
	async restore(projectId: string, owner: object): Promise<Readonly<{ baseline: string; originalFile: Readonly<{ id: string; name: string }> | null }> | null> {
		if (!validId(projectId)) throw new TypeError('Invalid project identity');
		await this.#tail.catch(() => undefined);
		if (!Object.hasOwn(this.#entries, projectId)) return null;
		const entry = this.#entries[projectId]!;
		if (entry.path === null) return { baseline: entry.baseline, originalFile: null };
		try { return { baseline: entry.baseline, originalFile: await this.originals.restoreProjectReference(entry, { owner }) }; }
		catch { return { baseline: entry.baseline, originalFile: null }; }
	}
}
function validId(value: string): boolean { return Boolean(value && value.length <= 256 && !['__proto__', 'constructor', 'prototype'].includes(value)); }
function validEntry(value: unknown): value is Entry {
	if (!value || typeof value !== 'object') return false;
	const entry = value as Partial<{ path: string | null; baseline: string; identity: Record<string, string> }>;
	if (typeof entry.baseline !== 'string' || !/^[a-f0-9]{64}$/u.test(entry.baseline)) return false;
	if (entry.path === null) return true;
	return typeof entry.path === 'string' && isAbsolute(entry.path) && !entry.path.includes('\0')
		&& !!entry.identity && ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].every(key => {
			const value = entry.identity?.[key];
			return typeof value === 'string' && (key.endsWith('Ns') ? /^-?\d+$/u : /^\d+$/u).test(value);
		});
}

function matchesIdentity(details: BigIntStats, expected: Record<string, string>): boolean {
	return details.isFile() && ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].every(key =>
		String(details[key as keyof typeof details]) === expected[key]);
}

async function hashArchive(path: string, expected: Record<string, string>): Promise<string | null> {
	const file = await open(path, 'r');
	try {
		const size = Number(expected.size);
		if (!Number.isSafeInteger(size) || size < 1 || !matchesIdentity(await file.stat({ bigint: true }), expected)) return null;
		const hash = createHash('sha256').update('soundscaper-delivery-scape-file-v1\0');
		for await (const chunk of file.createReadStream({ autoClose: false, end: size - 1 })) {
			hash.update(chunk as Buffer);
		}
		if (!matchesIdentity(await file.stat({ bigint: true }), expected)
			|| !matchesIdentity(await lstat(path, { bigint: true }), expected)) return null;
		return hash.digest('hex');
	} finally { await file.close(); }
}
