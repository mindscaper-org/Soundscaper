/* SPDX-License-Identifier: AGPL-3.0-only */

import { dialog, type BrowserWindow } from 'electron/main';

import { IPC, READ_PROFILE_SCAPE_RANGE_V1 } from './constants.js';
import { registerExternalMediaIpc } from './external-media-ipc.ts';
import { createPendingProjectDelivery } from './file-associations.js';
import { throwAfterReadCapabilityRollback, type ReadCapabilityStore } from './file-capabilities.js';
import type { OriginalFileOverwriteStore } from './original-file-overwrite.ts';
import { readProfileForSelectedPath, registerSelectedReadCapability } from './read-selection-service.js';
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
	reads: ReadCapabilityStore, originals: OriginalFileOverwriteStore): void {
	const relocate = <Descriptor extends { readonly url: string }>(descriptor: Descriptor): Descriptor => ({
		...descriptor, url: editorOrigin + new URL(descriptor.url).pathname,
	});
	const register = async (filePath: string, owner: object) => relocate(await registerSelectedReadCapability(reads, filePath, {
		owner, purpose: 'project',
		...(readProfileForSelectedPath('project', filePath) === READ_PROFILE_SCAPE_RANGE_V1 && { originalFiles: originals }),
	}));
	// Admission and delivery share the error class in this Electron bundle.
	pendingProjects.attach(ownerFor, (state) => createPendingProjectDelivery({
		...state, register, send: sendProjectOpen,
		async release(id: string, owner: object, descriptor: Awaited<ReturnType<typeof register>>) {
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
	handle(IPC.releaseRead, (_event, id) => pendingProjects.afterRelease(reads.release(readId(id), { owner: ownerFor() })));
	handle(IPC.chooseFiles, async (_event, value) => {
		const owner = ownerFor();
		const choice = validateFileChoice({ purpose: 'project' });
		if (value !== undefined) throw new TypeError('The project picker does not accept arguments.');
		const result = await dialog.showOpenDialog(windowFor(), { title: 'Open file', properties: ['openFile'], filters: choice.filters });
		if (result.canceled || owner !== ownerFor() || !result.filePaths.length) return [];
		if (result.filePaths.length !== 1) throw new TypeError('The project picker must return one file.');
		const descriptor = await register(result.filePaths[0]!, owner);
		if (owner !== ownerFor()) await throwAfterReadCapabilityRollback(reads, [descriptor], owner, new Error('The project picker document was replaced.'));
		return [descriptor];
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
