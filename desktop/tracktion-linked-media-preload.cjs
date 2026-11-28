/* SPDX-License-Identifier: AGPL-3.0-only */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('soundscaperLinkedMediaDesktop', Object.freeze({
	chooseLinkedAudioOriginal: () => ipcRenderer.invoke('soundscaper:v1:linked-audio:choose'),
	loadLinkedAudioOriginal: (request) => ipcRenderer.invoke('soundscaper:v1:linked-audio:load', request),
	reconcileLinkedOriginals: (references) => ipcRenderer.invoke('soundscaper:v1:linked-original:reconcile', references),
	releaseLinkedOriginal: (reference) => ipcRenderer.invoke('soundscaper:v1:linked-original:release', reference),
	releaseRead: (id) => ipcRenderer.invoke('soundscaper:v1:files:release', id),
}));
