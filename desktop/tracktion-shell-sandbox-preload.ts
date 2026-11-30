/* SPDX-License-Identifier: AGPL-3.0-only */

import { contextBridge, ipcRenderer } from 'electron';
import { createCpuProfilerPreload } from './cpu-profile-preload.ts';
import { createUpdatePreferencesPreload } from './update-preferences.ts';

function invoke(channel: string, value?: unknown): Promise<unknown> {
	return ipcRenderer.invoke(channel, value);
}

function subscribe(channel: string, listener: (value: unknown) => void) {
	const forward = (_event: Electron.IpcRendererEvent, value: unknown) => listener(value);
	ipcRenderer.on(channel, forward);
	return () => ipcRenderer.removeListener(channel, forward);
}

contextBridge.exposeInMainWorld('soundscaperTracktionShell', Object.freeze({
	cpuProfiler: Object.freeze({ ...createCpuProfilerPreload(channel => invoke(channel)), source: 'tracktion' }),
	getEnvironment: () => invoke('soundscaper:v1:environment'),
	setLocale: (locale: string) => invoke('soundscaper:v1:locale:set', locale),
	runWindowAction: (action: string) => invoke('soundscaper:v1:window:action', action),
	checkForUpdates: () => invoke('soundscaper:v1:updates:check'),
	...createUpdatePreferencesPreload(invoke),
	openExternal: (destination: string) => invoke('soundscaper:v1:external:open', destination),
	editText: (command: string) => invoke('soundscaper:v1:text:edit', command),
	onMenuCommand: (listener: (value: unknown) => void) => subscribe('soundscaper:v1:event:menu-command', listener),
	onWindowStateChanged: (listener: (value: unknown) => void) => subscribe('soundscaper:v1:event:window-state-changed', listener),
}));
