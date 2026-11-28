/* SPDX-License-Identifier: AGPL-3.0-only */

const { contextBridge, ipcRenderer } = require('electron');

const projectOpen = 'soundscaper:v1:event:project-open';

contextBridge.exposeInMainWorld('soundscaperLinkedMediaDesktop', Object.freeze({
	chooseLinkedAudioOriginal: () => ipcRenderer.invoke('soundscaper:v1:linked-audio:choose'),
	loadLinkedAudioOriginal: (request) => ipcRenderer.invoke('soundscaper:v1:linked-audio:load', request),
	reconcileLinkedOriginals: (references) => ipcRenderer.invoke('soundscaper:v1:linked-original:reconcile', references),
	releaseLinkedOriginal: (reference) => ipcRenderer.invoke('soundscaper:v1:linked-original:release', reference),
	releaseRead: (id) => ipcRenderer.invoke('soundscaper:v1:files:release', id),
	chooseProjectFiles: () => ipcRenderer.invoke('soundscaper:v1:files:choose'),
	chooseSaveTarget: (request) => ipcRenderer.invoke('soundscaper:v1:save:choose', request),
	releaseSaveTarget: (id) => ipcRenderer.invoke('soundscaper:v1:save:release-target', id),
	beginWrite: (request) => ipcRenderer.invoke('soundscaper:v1:save:begin', request),
	writeChunk: (request) => ipcRenderer.invoke('soundscaper:v1:save:chunk', request),
	finishWrite: (id) => ipcRenderer.invoke('soundscaper:v1:save:finish', id),
	abortWrite: (id) => ipcRenderer.invoke('soundscaper:v1:save:abort', id),
	prepareOriginalOverwrite: (id, allowProjectSavePicker) => ipcRenderer.invoke('soundscaper:v1:original-file:prepare-overwrite',
		allowProjectSavePicker === true ? { id, allowProjectSavePicker } : id),
	releaseOriginalFile: (id) => ipcRenderer.invoke('soundscaper:v1:original-file:release', id),
	rememberProjectFile: (request) => ipcRenderer.invoke('soundscaper:v1:project-saving:rememberProjectFile', request),
	restoreProjectFile: (id) => ipcRenderer.invoke('soundscaper:v1:project-saving:restoreProjectFile', id),
	confirmProjectSave: (request) => ipcRenderer.invoke('soundscaper:v1:project-saving:confirmProjectSave', request),
	signalProjectOpenReady: () => ipcRenderer.invoke('soundscaper:v1:renderer:ready'),
	resolveExternalMedia: (request) => ipcRenderer.invoke('soundscaper:v1:external-media:resolve', request),
	onOpenProject(listener) {
		if (typeof listener !== 'function') throw new TypeError('A project-open listener is required.');
		const handler = (_event, descriptor) => listener(descriptor,
			() => ipcRenderer.invoke('soundscaper:v1:files:claim-project-open', descriptor.id));
		ipcRenderer.on(projectOpen, handler);
		return () => { ipcRenderer.removeListener(projectOpen, handler); };
	},
}));
