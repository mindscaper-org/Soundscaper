/* SPDX-License-Identifier: AGPL-3.0-only */

import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, dialog, ipcMain, utilityProcess, type BrowserWindow } from 'electron/main';
import { IPC } from './constants.js';
import type { createTrustedDesktopIpc } from './main-trusted-ipc.ts';
import type { DesktopSettingsStore } from './settings.js';

/** Give Tracktion's PCM input and output the same desktop codec providers. */
export async function registerTracktionDesktopCodecs(options: Readonly<{
	desktopRoot: string; resourcesRoot: string; cacheRoot: string; settings: DesktopSettingsStore;
	handle: ReturnType<typeof createTrustedDesktopIpc>['handle']; ownerFor(): object; windowFor(): BrowserWindow | null;
}>) {
	const { desktopRoot, resourcesRoot, cacheRoot: userDataPath, settings, handle, ownerFor, windowFor } = options;
	const desktopModule = (name: string) => pathToFileURL(join(desktopRoot, name)).href;
	const [{ registerExternalFfmpegPreferences }, { registerDesktopAudioCodecs }] = await Promise.all([
		import(desktopModule('external-ffmpeg-registration.mjs')) as Promise<typeof import('./external-ffmpeg-registration.mjs')>,
		import(desktopModule('desktop-audio-codec-registration.mjs')) as Promise<typeof import('./desktop-audio-codec-registration.mjs')>,
	]);
	const common = { channels: IPC, handle, removeHandler: (channel: string) => ipcMain.removeHandler(channel),
		userDataPath, platform: process.platform, architecture: process.arch, environment: process.env };
	const ffmpeg = await registerExternalFfmpegPreferences({ ...common, settings, dialog, windowFor });
	try {
		const codecs = await registerDesktopAudioCodecs({ ...common, ownerFor, desktopRoot,
			runtimeRoot: join(resourcesRoot, 'runtime'), resourcesPath: resourcesRoot, packaged: app.isPackaged,
			operatingSystemVersion: process.getSystemVersion(), externalFfmpegPreferences: ffmpeg.service,
			forkUtilityProcess: utilityProcess.fork.bind(utilityProcess),
		});
		return { preferences: ffmpeg.service, revokeOwner: codecs.revokeOwner,
			async dispose() { try { await codecs.dispose(); } finally { ffmpeg.dispose(); } } };
	} catch (error) {
		ffmpeg.dispose();
		throw error;
	}
}
