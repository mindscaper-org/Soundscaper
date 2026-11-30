/* SPDX-License-Identifier: AGPL-3.0-only */

import type { ProjectFileAssociations } from './project-file-associations.ts';
import type { ExactOriginalFileIdentity } from './original-file-identity.ts';
import type { ResolvedScapeFile } from './scape-file-references.ts';
import type { TemporaryProjectStorage } from './temporary-project-storage.ts';

interface ScapeReads {
	resolve(id: string, owner: object): Promise<{ path: string; identity: ExactOriginalFileIdentity } | null>;
	register(file: ResolvedScapeFile, owner: object, edit: boolean): PromiseLike<unknown>;
}

interface Options {
	readonly handle: (channel: string, handler: (event: unknown, value: unknown) => unknown) => void;
	readonly ownerFor: (event: unknown) => object;
	readonly channels: Readonly<Record<string, string>>;
	readonly files: ProjectFileAssociations;
	readonly scapeReads?: ScapeReads;
	readonly storage?: Pick<TemporaryProjectStorage, 'status' | 'select'>;
	readonly chooseFolder?: (defaultPath: string) => Promise<string | null>;
	readonly prompt: (options: Readonly<{ title: string; message: string; buttons: string[]; defaultId: number; cancelId: number; type: 'question'; noLink: boolean }>) => Promise<{ response: number }>;
}
export function registerProjectSavingIpc(d: Options): void {
	const register = (name: string, operation: (owner: object, value: unknown) => unknown) => {
		const channel = d.channels[name]; if (!channel) throw new Error(`Missing project saving channel ${name}`);
		d.handle(channel, (event, value) => operation(d.ownerFor(event), value));
	};
	register('rememberProjectFile', (owner, value) => {
		const row = value as { projectId?: unknown; originalId?: unknown; baseline?: unknown };
		return d.files.remember(text(row.projectId, 256), row.originalId === null ? null : text(row.originalId, 48), text(row.baseline, 64), owner);
	});
	register('restoreProjectFile', (owner, value) => d.files.restore(text(value, 256), owner));
	const reads = d.scapeReads;
	if (reads) register('scapeFileReferences', async (owner, value) => {
		const request = value as { operation?: unknown; id?: unknown; recent?: unknown; edit?: unknown };
		const refs = d.files.references;
		switch (request?.operation) {
			case 'recent': return await refs.recent();
			case 'clear': return await refs.clearRecent();
			case 'remember': {
				const grant = await reads.resolve(opaque(request.id, 64), owner);
				if (grant === null) throw new Error('The Scape file selection is unavailable.');
				return await refs.remember(grant.path, request.recent === true, grant.identity);
			}
			case 'open': {
				const file = await refs.resolve(opaque(request.id, 48));
				if (file === null) return null;
				return { version: file.version, descriptor: await reads.register(file, owner, request.edit === true) };
			}
			case 'version': return (await refs.resolve(opaque(request.id, 48)))?.version ?? null;
			default: throw new TypeError('Invalid Scape file request');
		}
	});
	const { storage, chooseFolder } = d;
	if (storage && chooseFolder) {
		register('temporaryDataStatus', () => storage.status());
		register('chooseTemporaryDataFolder', async () => {
			const selected = await chooseFolder(storage.status().selectedFolder);
			return selected ? storage.select(selected) : storage.status();
		});
	}
	register('confirmProjectSave', async (_owner, value) => {
		const row = value as Record<string, unknown>;
		const result = await d.prompt({ type: 'question', title: text(row.title, 200), message: text(row.message, 1000),
			buttons: [text(row.save, 100), text(row.discard, 100), text(row.cancel, 100)], defaultId: 0, cancelId: 2, noLink: true });
		return ['save', 'discard', 'cancel'][result.response] ?? 'cancel';
	});
}
function text(value: unknown, maximum: number): string {
	if (typeof value !== 'string' || !value || value.length > maximum || value.includes('\0')) throw new TypeError('Invalid project saving request');
	return value;
}
function opaque(value: unknown, length: number): string {
	if (typeof value !== 'string' || value.length !== length || !/^[a-f0-9]+$/u.test(value)) throw new TypeError('Invalid Scape file capability');
	return value;
}
