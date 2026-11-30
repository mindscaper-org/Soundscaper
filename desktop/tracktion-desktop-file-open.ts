/* SPDX-License-Identifier: AGPL-3.0-only */

import { dialog, type BrowserWindow } from 'electron/main';

import { readClosedDomainRecord } from '../src/common/foundation/closed-domain-value.ts';

import { IPC } from './constants.js';
import { registerExternalMediaIpc } from './external-media-ipc.ts';
import { createPendingProjectDelivery } from './file-associations.js';
import { throwAfterReadCapabilityRollback, type ReadCapabilityStore } from './file-capabilities.js';
import type { OriginalFileOverwriteStore } from './original-file-overwrite.ts';
import { registerSelectedReadCapability } from './read-selection-service.js';
import type { SesxMediaSessionStore } from './sesx-media-session.mjs';
import type { TracktionPendingProjects } from './tracktion-pending-projects.ts';
import { acceptsFile, validateFileChoice } from './validation.js';

export interface TracktionFileRenderer {
	readonly handle: (channel: string, listener: (event: unknown, value?: unknown) => unknown) => void;
	readonly removeHandler: (channel: string) => void;
	readonly ownerFor: () => object;
	readonly windowFor: () => BrowserWindow;
	readonly editorOrigin: string;
	readonly sendProjectOpen: (descriptor: unknown) => boolean;
	readonly pendingProjects: TracktionPendingProjects;
}

export function registerTracktionProjectFiles({ handle, ownerFor, windowFor, editorOrigin, sendProjectOpen, pendingProjects }: TracktionFileRenderer,
	reads: ReadCapabilityStore, originals: OriginalFileOverwriteStore, sessionMedia: SesxMediaSessionStore): void {
	const relocate = <Descriptor extends { readonly url: string }>(descriptor: Descriptor): Descriptor => ({
		...descriptor, url: editorOrigin + new URL(descriptor.url).pathname,
	});
	const register = async (filePath: string, owner: object) => {
		const descriptor = relocate(await registerSelectedReadCapability(reads, filePath, {
			owner, purpose: 'project', originalFiles: originals,
		}));
		if (!/\.(?:sesx?|edl|otio|fcpxml|omfi?|aaf|adl|ardour|scraftz?|pt[fxs]|nhsx|rpp)$/iu.test(filePath)) return descriptor;
		try {
			await sessionMedia.registerSelection(descriptor.id, filePath, { owner });
			if (owner !== ownerFor()) throw new Error('The session media picker document was replaced.');
			return descriptor;
		} catch (error) {
			sessionMedia.release(descriptor.id, { owner });
			return await throwAfterReadCapabilityRollback(reads, [descriptor], owner, error);
		}
	};
	// Admission and delivery share the error class in this Electron bundle.
	pendingProjects.attach(ownerFor, (state) => createPendingProjectDelivery({
		...state, register, send: sendProjectOpen,
		async release(id: string, owner: object, descriptor: Awaited<ReturnType<typeof register>>) {
			sessionMedia.release(id, { owner });
			const release = reads.release(id, { owner });
			try { if ('originalFile' in descriptor && descriptor.originalFile) originals.release(descriptor.originalFile.id, { owner }); }
			finally { await release; }
			return await release;
		},
		reportError: (error: unknown) => {
			void dialog.showMessageBox(windowFor(), { type: 'error', title: 'Could not open project',
				message: 'Soundscaper could not read the selected project.', detail: error instanceof Error ? error.message : String(error) }).catch(console.error);
		},
	}));
	handle(IPC.rendererReady, () => { pendingProjects.ready(ownerFor()); });
	handle(IPC.claimPendingProjectOpen, (_event, id) => pendingProjects.claim(readId(id), ownerFor()));
	handle(IPC.releaseRead, (_event, value) => {
		const id = readId(value), owner = ownerFor();
		sessionMedia.release(id, { owner });
		return pendingProjects.afterRelease(reads.release(id, { owner }));
	});
	handle(IPC.sesxResolveMedia, async (_event, value) => {
		const request = readClosedDomainRecord(value, 'Session media lookup', ['sessionReadId', 'relativePath', 'mediaRootId'],
			['sessionReadId', 'relativePath']);
		const resolved = await sessionMedia.resolve({ owner: ownerFor(), sessionReadId: readId(request.sessionReadId),
			relativePath: request.relativePath, ...(request.mediaRootId === undefined ? {} : { mediaRootId: request.mediaRootId }) });
		return resolved.status === 'found' ? { ...resolved, descriptor: relocate(resolved.descriptor) } : resolved;
	});
	handle(IPC.sesxChooseFolder, (_event, value) => {
		const request = readClosedDomainRecord(value, 'Session media folder', ['sessionReadId']);
		return sessionMedia.chooseFolder({ owner: ownerFor(), sessionReadId: readId(request.sessionReadId) });
	});
	handle(IPC.sesxReleaseSession, (_event, value) => sessionMedia.release(readId(value), { owner: ownerFor() }));
	handle(IPC.chooseFiles, async (_event, value) => {
		const owner = ownerFor();
		const request = value === undefined ? null : readClosedDomainRecord(value, 'Tracktion file picker', ['purpose', 'multiple']);
		if (request && (typeof request.multiple !== 'boolean'
			|| (request.purpose !== 'audio' && request.purpose !== 'media' && request.purpose !== 'audio-video'
				&& (request.purpose !== 'scape' || request.multiple)))) {
			throw new TypeError('Invalid Tracktion file picker options.');
		}
		const choice = validateFileChoice({ purpose: request?.purpose ?? 'project', multiple: request?.multiple === true });
		const result = await dialog.showOpenDialog(windowFor(), { title: request && choice.purpose !== 'scape' ? 'Import files' : 'Open file',
			properties: choice.multiple ? ['openFile', 'multiSelections'] : ['openFile'], filters: choice.filters });
		if (result.canceled || owner !== ownerFor() || !result.filePaths.length) return [];
		if (result.filePaths.length > (choice.multiple ? 100 : 1)) throw new RangeError('Too many files were selected.');
		const descriptors: Awaited<ReturnType<typeof register>>[] = [];
		try {
			for (const path of result.filePaths) {
				descriptors.push(request ? relocate(await registerSelectedReadCapability(reads, path, {
					owner, purpose: choice.purpose, ...(choice.purpose !== 'audio' && choice.purpose !== 'scape' && { originalFiles: originals }),
				})) : await register(path, owner));
				if (owner !== ownerFor()) throw new Error('The file picker document was replaced.');
			}
			return descriptors;
		} catch (error) {
			for (const descriptor of descriptors) {
				sessionMedia.release(descriptor.id, { owner });
				if (descriptor.originalFile) originals.release(descriptor.originalFile.id, { owner });
			}
			return await throwAfterReadCapabilityRollback(reads, descriptors, owner, error);
		}
	});
	registerExternalMediaIpc({ channels: IPC, ownerFor, acceptsFile,
		readCapabilities: {
			resolveHelperGrant: (id, options) => reads.resolveHelperGrant(id, options),
			registerSelectedRangePath: async (path, options) => relocate(await reads.registerSelectedRangePath(path, options)),
		}, handle,
	});
}

function readId(value: unknown): string {
	if (typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value)) throw new TypeError('Invalid read identifier.');
	return value;
}
