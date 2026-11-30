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

type Storage = ReturnType<typeof configureDesktopStorage>;
type TrustedIpc = ReturnType<typeof createTrustedDesktopIpc>;
type RegisterAssistance = typeof import('./assistance-registration.mjs').registerAssistance;

export type TracktionAssistance = (
	window: BrowserWindow, editorUrl: string, ipc: TrustedIpc, ownerFor: () => object,
) => { denoising: TracktionModelPorts; revokeOwner(owner: object): Promise<number>; dispose(): Promise<void> };

/** Load the prepared application’s authenticated model and runtime services. */
export async function prepareTracktionAssistance(root: string, profile: string, policy: ManagedPolicy,
	storage: Storage | null): Promise<TracktionAssistance> {
	const fromDesktop = (name: string) => pathToFileURL(join(root, 'desktop', name)).href;
	const [{ registerAssistance }, { DesktopSettingsStore: Settings }] = await Promise.all([
		import(fromDesktop('assistance-registration.mjs')) as Promise<{ registerAssistance: RegisterAssistance }>,
		import(fromDesktop('settings.js')) as Promise<{ DesktopSettingsStore: typeof DesktopSettingsStore }>,
	]);
	const settings = new Settings(join(storage?.configRoot ?? profile, 'desktop-settings.json'));
	await settings.load([app.getLocale(), ...app.getPreferredSystemLanguages()], policy.desktopPreferences);
	return (window, editorUrl, { handle, on }, ownerFor) => {
		const assistance = registerAssistance({
			channels: IPC, handle, on, app, settings, dialog,
			windowFor: () => window.isDestroyed() ? null : window,
			sendToRenderer: (channel: string, value: unknown) => {
				if (!window.isDestroyed() && window.webContents.getURL() === editorUrl) window.webContents.send(channel, value);
			},
			storagePaths: storage,
			externalFfmpegPreferences: undefined,
			onOperationError: (error: unknown) => console.error('Local Assistance failed.', error),
			fetchImpl: managedFetch(policy, 'ModelDownloadsAllowed'),
			rendererDenoising: false,
		});
		const search = registerAssistanceSemanticSearchMainIpc({
			handle, ownerFor, removeHandler: channel => ipcMain.removeHandler(channel), query: assistance.semanticQuery,
		});
		return { denoising: assistance.denoising, revokeOwner: search.revokeOwner,
			async dispose() { try { await search.dispose(); } finally { await assistance.dispose(); } },
		};
	};
}
