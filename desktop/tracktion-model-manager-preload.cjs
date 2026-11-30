/* SPDX-License-Identifier: AGPL-3.0-only */

const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame) {
	const prefix = 'soundscaper:v1:assistance:';
	const progress = 'soundscaper:v1:event:assistance-progress';
	contextBridge.exposeInMainWorld('soundscaperTracktionModels', Object.freeze({
		listAssistanceModels: () => ipcRenderer.invoke(prefix + 'list'),
		installAssistanceModel: (id) => ipcRenderer.invoke(prefix + 'install', id),
		cancelAssistanceModelInstall: (id) => ipcRenderer.invoke(prefix + 'install:cancel', id),
		installPreseededAssistanceModel: (id) => ipcRenderer.invoke(prefix + 'install-preseeded', id),
		reconcileAssistanceModels: () => ipcRenderer.invoke(prefix + 'reconcile'),
		collectAssistanceModelGarbage: () => ipcRenderer.invoke(prefix + 'garbage-collect'),
		listAssistanceModelNotices: () => ipcRenderer.invoke(prefix + 'notices'),
		relocateAssistanceModels: () => ipcRenderer.invoke(prefix + 'relocate'),
		removeAssistanceModel: (id) => ipcRenderer.invoke(prefix + 'remove', id),
		onAssistanceInstallProgress(listener) {
			if (typeof listener !== 'function') throw new TypeError('A model installation listener is required.');
			const receive = (_event, value) => listener(value);
			ipcRenderer.on(progress, receive);
			return () => { ipcRenderer.removeListener(progress, receive); };
		},
	}));
}
