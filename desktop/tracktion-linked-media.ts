/* SPDX-License-Identifier: AGPL-3.0-only */

import { dirname } from 'node:path';
import { dialog } from 'electron/main';

import { APP_ORIGIN, IPC } from './constants.js';
import { ReadCapabilityStore } from './file-capabilities.js';
import { registerDesktopLinkedAudioLocatorIpc } from './linked-video-locator-ipc.js';
import { FileDesktopLinkedVideoLocatorRegistry } from './linked-video-locator-registry.ts';
import { DesktopLinkedVideoLocatorStore, type LoadedDesktopLinkedVideoLocator } from './linked-video-locator-store.ts';
import { errorResponse, ProtocolError, serveCapability } from './protocol.js';
import { createDesktopSaveSizeWarningConfirmation } from './save-size-warning-dialog.ts';
import { SesxMediaSessionStore } from './sesx-media-session.mjs';
import type { TemporaryProjectStorage } from './temporary-project-storage.ts';
import { registerTracktionProjectFiles, type TracktionFileRenderer } from './tracktion-desktop-file-open.ts';
import { openTracktionProjectSaves } from './tracktion-desktop-file-save.ts';

/** Reuse the existing on-disk bindings and owner-scoped media reads in the Tracktion window. */
export async function openTracktionLinkedMedia(registryPath: string, configRoot = dirname(registryPath),
	projectDirectory?: () => Promise<string | null>, temporaryStorage?: Pick<TemporaryProjectStorage, 'status' | 'select'>) {
	const reads = new ReadCapabilityStore({ confirmFileSizeWarning: createDesktopSaveSizeWarningConfirmation((options) => dialog.showMessageBox(options), 'loading') });
	const locators = new DesktopLinkedVideoLocatorStore({
		readCapabilities: reads,
		registry: new FileDesktopLinkedVideoLocatorRegistry(registryPath),
		confirmFileSizeWarning: createDesktopSaveSizeWarningConfirmation((options) => dialog.showMessageBox(options), 'linking'),
	});
	const projectSaves = await locators.ready().then(() => openTracktionProjectSaves(reads, configRoot, projectDirectory, temporaryStorage)).catch(async (error: unknown) => {
		await Promise.all([locators.dispose(), reads.dispose()]);
		throw error;
	});
	const removeHandlers: (() => void)[] = [];
	let sessionMedia: SesxMediaSessionStore | undefined;
	let disposal: Promise<void> | undefined;
	return {
		projectFiles: projectSaves.files,
		registerRenderer(options: TracktionFileRenderer): void {
			sessionMedia = new SesxMediaSessionStore({ readCapabilities: reads, dialog, windowFor: options.windowFor });
			const releaseRead = (id: string, owner: object) => reads.release(id, { owner });
			const handle: TracktionFileRenderer['handle'] = (channel, listener) => {
				const relocate = options.editorOrigin !== APP_ORIGIN && channel === IPC.loadLinkedAudioOriginal;
				options.handle(channel, relocate ? async (event, value) => {
					const loaded = await listener(event, value) as LoadedDesktopLinkedVideoLocator | null;
					return loaded && { ...loaded, descriptor: { ...loaded.descriptor,
						url: options.editorOrigin + new URL(loaded.descriptor.url).pathname } };
				} : listener);
				removeHandlers.push(() => options.removeHandler(channel));
			};
			registerDesktopLinkedAudioLocatorIpc({ dialog, handle, ownerFor: options.ownerFor,
				windowFor: options.windowFor, releaseRead, store: locators });
			registerTracktionProjectFiles({ ...options, handle }, reads, projectSaves.originals, sessionMedia);
			projectSaves.registerRenderer({ ...options, handle });
		},
		async serve(request: Request, url: URL): Promise<Response> {
			try { return await serveCapability(request, url, reads); }
			catch (error) { return errorResponse(error instanceof ProtocolError ? error.status : 500); }
		},
		async revokeOwner(owner: object): Promise<void> {
			locators.revokeOwner(owner);
			sessionMedia?.revokeOwner(owner);
			await Promise.all([reads.revokeOwner(owner), projectSaves.revokeOwner(owner)]);
		},
		dispose(): Promise<void> {
			for (const remove of removeHandlers.splice(0)) remove();
			sessionMedia?.dispose();
			disposal ??= Promise.all([locators.dispose(), reads.dispose(), projectSaves.dispose()]).then(() => undefined);
			return disposal;
		},
	};
}

export type TracktionLinkedMedia = Awaited<ReturnType<typeof openTracktionLinkedMedia>>;
