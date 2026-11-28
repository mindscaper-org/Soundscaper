/* SPDX-License-Identifier: AGPL-3.0-only */

import { dialog, type BrowserWindow } from 'electron/main';

import { APP_ORIGIN, IPC } from './constants.js';
import { ReadCapabilityStore } from './file-capabilities.js';
import { registerDesktopLinkedAudioLocatorIpc } from './linked-video-locator-ipc.js';
import { FileDesktopLinkedVideoLocatorRegistry } from './linked-video-locator-registry.ts';
import { DesktopLinkedVideoLocatorStore, type LoadedDesktopLinkedVideoLocator } from './linked-video-locator-store.ts';
import { errorResponse, ProtocolError, serveCapability } from './protocol.js';
import { createDesktopSaveSizeWarningConfirmation } from './save-size-warning-dialog.ts';

interface RendererRegistration {
	readonly handle: (channel: string, listener: (event: unknown, value?: unknown) => unknown) => void;
	readonly removeHandler: (channel: string) => void;
	readonly ownerFor: () => object;
	readonly windowFor: () => BrowserWindow;
	readonly editorOrigin: string;
}

/** Reuse the existing on-disk bindings and owner-scoped media reads in the Tracktion window. */
export async function openTracktionLinkedMedia(registryPath: string) {
	const reads = new ReadCapabilityStore({ confirmFileSizeWarning: createDesktopSaveSizeWarningConfirmation((options) => dialog.showMessageBox(options), 'loading') });
	const locators = new DesktopLinkedVideoLocatorStore({
		readCapabilities: reads,
		registry: new FileDesktopLinkedVideoLocatorRegistry(registryPath),
		confirmFileSizeWarning: createDesktopSaveSizeWarningConfirmation((options) => dialog.showMessageBox(options), 'linking'),
	});
	try { await locators.ready(); }
	catch (error) { await reads.dispose(); throw error; }
	const removeHandlers: (() => void)[] = [];
	let disposal: Promise<void> | undefined;
	return {
		registerRenderer(options: RendererRegistration): void {
			const releaseRead = (id: string, owner: object) => reads.release(id, { owner });
			const handle: RendererRegistration['handle'] = (channel, listener) => {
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
			handle(IPC.releaseRead, (_event, id) => {
				if (typeof id !== 'string' || !/^[a-f0-9]{64}$/u.test(id)) throw new TypeError('Invalid read identifier.');
				return releaseRead(id, options.ownerFor());
			});
		},
		async serve(request: Request, url: URL): Promise<Response> {
			try { return await serveCapability(request, url, reads); }
			catch (error) { return errorResponse(error instanceof ProtocolError ? error.status : 500); }
		},
		async revokeOwner(owner: object): Promise<void> {
			locators.revokeOwner(owner);
			await reads.revokeOwner(owner);
		},
		dispose(): Promise<void> {
			for (const remove of removeHandlers.splice(0)) remove();
			disposal ??= Promise.all([locators.dispose(), reads.dispose()]).then(() => undefined);
			return disposal;
		},
	};
}

export type TracktionLinkedMedia = Awaited<ReturnType<typeof openTracktionLinkedMedia>>;
