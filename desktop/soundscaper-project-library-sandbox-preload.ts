/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	createSoundscaperDesktopProjectLibraryMainPreloadBridge,
} from './soundscaper-project-library-main-preload.ts';

import type { ProjectRecoveryCandidate } from '../src/common/editor/storage/project-recovery-repository.ts';
import { SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS, type SoundscaperDesktopProjectRecoveryBridge } from '../src/soundscaper/desktop-project-recovery-bridge.ts';

 declare const require: (specifier: 'electron') => Readonly<{
	contextBridge: Readonly<{ exposeInMainWorld(name: string, value: unknown): void }>;
	ipcRenderer: Readonly<{ invoke(channel: string, value?: unknown): Promise<unknown> }>;
}>;

const { contextBridge, ipcRenderer } = require('electron');
const api = createSoundscaperDesktopProjectLibraryMainPreloadBridge({
	invoke: (channel: string, value?: unknown) => ipcRenderer.invoke(channel, value),
});

contextBridge.exposeInMainWorld(
	'soundscaperProjectLibraryDesktop',
	Object.freeze({ v1: api }),
);

const recovery: SoundscaperDesktopProjectRecoveryBridge = Object.freeze({
	listProjectRecoverySummaries: async () => { await api.connect(); return await ipcRenderer.invoke(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.list) as Awaited<ReturnType<SoundscaperDesktopProjectRecoveryBridge['listProjectRecoverySummaries']>>; },
	readProjectRecoveryCandidates: async (projectId: string) => { await api.connect(); return await ipcRenderer.invoke(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.read, projectId) as Awaited<ReturnType<SoundscaperDesktopProjectRecoveryBridge['readProjectRecoveryCandidates']>>; },
	readProjectRecoveryCandidate: async (projectId: string, revision: number) => {
		await api.connect();
		const result = await ipcRenderer.invoke(SOUNDSCAPER_PROJECT_RECOVERY_CHANNELS.readCandidate, { projectId, revision });
		return result as ProjectRecoveryCandidate | null;
	},
});
contextBridge.exposeInMainWorld('soundscaperProjectRecoveryDesktop', recovery);
