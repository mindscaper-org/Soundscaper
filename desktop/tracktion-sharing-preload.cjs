/* SPDX-License-Identifier: AGPL-3.0-only */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('soundscaperTracktionSharing', Object.freeze({
	openFreesoundAuthorization: url => ipcRenderer.invoke('soundscaper:v1:freesound:authorize', url),
	openAudiocomAuthorization: url => ipcRenderer.invoke('soundscaper:v1:audiocom:authorize', url),
	openAudiocomLink: url => ipcRenderer.invoke('soundscaper:v1:audiocom:link', url),
}));
