/* SPDX-License-Identifier: AGPL-3.0-only */

const { contextBridge, ipcRenderer } = require('electron');

const projectOpen = 'soundscaper:v1:event:project-open';
const closeRequested = 'soundscaper:v1:event:close-requested';
const scapeFile = (operation, details) => ipcRenderer.invoke('soundscaper:v1:project-saving:scapeFileReferences', { operation, ...details });

contextBridge.exposeInMainWorld('soundscaperLinkedMediaDesktop', Object.freeze({
	chooseLinkedAudioOriginal: () => ipcRenderer.invoke('soundscaper:v1:linked-audio:choose'),
	loadLinkedAudioOriginal: (request) => ipcRenderer.invoke('soundscaper:v1:linked-audio:load', request),
	reconcileLinkedOriginals: (references) => ipcRenderer.invoke('soundscaper:v1:linked-original:reconcile', references),
	releaseLinkedOriginal: (reference) => ipcRenderer.invoke('soundscaper:v1:linked-original:release', reference),
	releaseRead: (id) => ipcRenderer.invoke('soundscaper:v1:files:release', id),
	chooseProjectFiles: () => ipcRenderer.invoke('soundscaper:v1:files:choose'),
	chooseScapeFiles: () => ipcRenderer.invoke('soundscaper:v1:files:choose', { purpose: 'scape', multiple: false }),
	chooseAudioFiles: (multiple) => ipcRenderer.invoke('soundscaper:v1:files:choose', { purpose: 'audio', multiple: multiple === true }),
	chooseMediaFiles: (purpose, multiple) => ipcRenderer.invoke('soundscaper:v1:files:choose', { purpose, multiple: multiple === true }),
	resolveSesxMedia: (request) => ipcRenderer.invoke('soundscaper:v1:sesx:media:resolve', request),
	chooseSesxMediaFolder: (request) => ipcRenderer.invoke('soundscaper:v1:sesx:folder:choose', request),
	releaseSesxSession: (id) => ipcRenderer.invoke('soundscaper:v1:sesx:session:release', id),
	chooseSaveTarget: (request) => ipcRenderer.invoke('soundscaper:v1:save:choose', request),
	chooseBatchSaveDirectory: ({ suggestedNames }) => ipcRenderer.invoke('soundscaper:v1:save:choose', { kind: 'macro-file-folder', suggestedNames }),
	planBatchSaveOutputs: ({ batchId, suggestedNames }) => ipcRenderer.invoke('soundscaper:v1:save:choose', { kind: 'macro-file-plan', batchId, suggestedNames }),
	prepareBatchSaveTarget: ({ batchId, index }) => ipcRenderer.invoke('soundscaper:v1:save:choose', { kind: 'macro-file-target', batchId, index }),
	releaseBatchSaveDirectory: (batchId) => ipcRenderer.invoke('soundscaper:v1:save:choose', { kind: 'macro-file-release', batchId }),
	getDesktopAudioCodecCapabilities: (query) => ipcRenderer.invoke('soundscaper:v1:codecs:audio:capabilities', query),
	runDesktopAudioCodecOperation: (request) => ipcRenderer.invoke('soundscaper:v1:codecs:audio:execute', request),
	cancelDesktopAudioCodecOperation: (id) => ipcRenderer.invoke('soundscaper:v1:codecs:audio:cancel', id),
	runDesktopAudioCodecStreamCommand: (command) => ipcRenderer.invoke('soundscaper:v1:codecs:audio:stream', command),
	getExternalFfmpegStatus: () => ipcRenderer.invoke('soundscaper:v1:ffmpeg:status'),
	chooseExternalFfmpeg: () => ipcRenderer.invoke('soundscaper:v1:ffmpeg:choose'),
	clearExternalFfmpeg: () => ipcRenderer.invoke('soundscaper:v1:ffmpeg:clear'),
	rescanExternalFfmpeg: () => ipcRenderer.invoke('soundscaper:v1:ffmpeg:rescan'),
	installExternalFfmpeg: () => ipcRenderer.invoke('soundscaper:v1:ffmpeg:install'),
	releaseSaveTarget: (id) => ipcRenderer.invoke('soundscaper:v1:save:release-target', id),
	beginWrite: (request) => ipcRenderer.invoke('soundscaper:v1:save:begin', request),
	writeChunk: (request) => ipcRenderer.invoke('soundscaper:v1:save:chunk', request),
	patchFinalPrefix: (request) => ipcRenderer.invoke('soundscaper:v1:save:prefix', request),
	finishWrite: (id) => ipcRenderer.invoke('soundscaper:v1:save:finish', id),
	abortWrite: (id) => ipcRenderer.invoke('soundscaper:v1:save:abort', id),
	prepareOriginalOverwrite: (id, allowProjectSavePicker) => ipcRenderer.invoke('soundscaper:v1:original-file:prepare-overwrite',
		allowProjectSavePicker === true ? { id, allowProjectSavePicker } : id),
	releaseOriginalFile: (id) => ipcRenderer.invoke('soundscaper:v1:original-file:release', id),
	rememberProjectFile: (request) => ipcRenderer.invoke('soundscaper:v1:project-saving:rememberProjectFile', request),
	restoreProjectFile: (id) => ipcRenderer.invoke('soundscaper:v1:project-saving:restoreProjectFile', id),
	scapeFiles: Object.freeze({
		recent: () => scapeFile('recent'),
		clear: () => scapeFile('clear'),
		remember: (id, recent) => scapeFile('remember', { id, recent: recent === true }),
		open: (id, edit) => scapeFile('open', { id, edit: edit === true }),
		version: (id) => scapeFile('version', { id }),
	}),
	confirmProjectSave: (request) => ipcRenderer.invoke('soundscaper:v1:project-saving:confirmProjectSave', request),
	convertEditableCopy: (intent) => ipcRenderer.invoke('soundscaper-tracktion:convert-editable-copy', intent),
	temporaryDataStatus: () => ipcRenderer.invoke('soundscaper:v1:project-saving:temporaryDataStatus'),
	chooseTemporaryDataFolder: () => ipcRenderer.invoke('soundscaper:v1:project-saving:chooseTemporaryDataFolder'),
	signalProjectOpenReady: () => ipcRenderer.invoke('soundscaper:v1:renderer:ready'),
	signalReady: () => ipcRenderer.invoke('soundscaper:v1:close:ready'),
	respondToClose: (value) => ipcRenderer.invoke('soundscaper:v1:close:respond', { requestId: value?.requestId, allow: value?.allow === true }),
	resolveExternalMedia: (request) => ipcRenderer.invoke('soundscaper:v1:external-media:resolve', request),
	onCloseRequested(listener) {
		if (typeof listener !== 'function') throw new TypeError('A close listener is required.');
		const handler = (_event, request) => listener(request);
		ipcRenderer.on(closeRequested, handler);
		return () => { ipcRenderer.removeListener(closeRequested, handler); };
	},
	onOpenProject(listener) {
		if (typeof listener !== 'function') throw new TypeError('A project-open listener is required.');
		const handler = (_event, descriptor) => listener(descriptor,
			() => ipcRenderer.invoke('soundscaper:v1:files:claim-project-open', descriptor.id));
		ipcRenderer.on(projectOpen, handler);
		return () => { ipcRenderer.removeListener(projectOpen, handler); };
	},
}));
