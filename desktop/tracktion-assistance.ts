/* SPDX-License-Identifier: AGPL-3.0-only */

import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { app, dialog, ipcMain, type BrowserWindow } from 'electron/main';

import { registerAssistanceSemanticSearchMainIpc } from './assistance-semantic-search-main-ipc.ts';
import { IPC } from './constants.js';
import type { configureDesktopStorage } from './desktop-storage-bootstrap.ts';
import type { createTrustedDesktopIpc } from './main-trusted-ipc.ts';
import { managedFetch } from './managed-network-policy.ts';
import type { ManagedPolicy } from './managed-policy.ts';
import type { DesktopSettingsStore } from './settings.js';
import type { TracktionModelPorts } from './tracktion-ai-denoise-port.ts';
import { registerTracktionDesktopCodecs } from './tracktion-desktop-codecs.ts';

type Storage = ReturnType<typeof configureDesktopStorage>;
type TrustedIpc = ReturnType<typeof createTrustedDesktopIpc>;
type RegisterAssistance = typeof import('./assistance-registration.mjs').registerAssistance;

export type TracktionAssistance = (
	window: BrowserWindow, editorUrl: string, ipc: TrustedIpc, ownerFor: () => object,
) => { denoising: TracktionModelPorts; ready: Promise<void>; revokeOwner(owner: object): Promise<void>; dispose(): Promise<void> };

/** Load the prepared application’s authenticated model and runtime services. */
export async function prepareTracktionAssistance(root: string, resourcesRoot: string, profile: string, policy: ManagedPolicy,
	storage: Storage | null): Promise<TracktionAssistance> {
	const fromDesktop = (name: string) => pathToFileURL(join(root, 'desktop', name)).href;
	const [{ registerAssistance }, { DesktopSettingsStore: Settings }] = await Promise.all([
		import(fromDesktop('assistance-registration.mjs')) as Promise<{ registerAssistance: RegisterAssistance }>,
		import(fromDesktop('settings.js')) as Promise<{ DesktopSettingsStore: typeof DesktopSettingsStore }>,
	]);
	const settings = new Settings(join(storage?.configRoot ?? profile, 'desktop-settings.json'));
	await settings.load([app.getLocale(), ...app.getPreferredSystemLanguages()], policy.desktopPreferences);
	return (window, editorUrl, { handle, on }, ownerFor) => {
		const windowFor = () => window.isDestroyed() ? null : window;
		let codecs: Awaited<ReturnType<typeof registerTracktionDesktopCodecs>> | undefined;
		const assistance = registerAssistance({
			channels: IPC, handle, on, app, settings, dialog,
			windowFor,
			sendToRenderer: (channel: string, value: unknown) => {
				if (!window.isDestroyed() && window.webContents.getURL() === editorUrl) window.webContents.send(channel, value);
			},
			storagePaths: storage,
			externalFfmpegPreferences: { admission: () => codecs?.preferences.admission() ?? null,
				invalidateAdmission: () => codecs?.preferences.invalidateAdmission() },
			onOperationError: (error: unknown) => console.error('Local Assistance failed.', error),
			fetchImpl: managedFetch(policy, 'ModelDownloadsAllowed'),
			rendererDenoising: false,
		});
		const search = registerAssistanceSemanticSearchMainIpc({
			handle, ownerFor, removeHandler: channel => ipcMain.removeHandler(channel), query: assistance.semanticQuery,
		});
		const ready = registerTracktionDesktopCodecs({ desktopRoot: join(root, 'desktop'), resourcesRoot,
			cacheRoot: storage?.cacheRoot ?? profile, settings, handle, ownerFor, windowFor })
			.then(value => { codecs = value; });
		return { denoising: assistance.denoising, ready,
			async revokeOwner(owner) { await Promise.all([search.revokeOwner(owner), codecs?.revokeOwner(owner)]); },
			async dispose() {
				await ready.catch(() => undefined);
				try { await Promise.all([search.dispose(), codecs?.dispose()]); } finally { await assistance.dispose(); }
			},
		};
	};
}
