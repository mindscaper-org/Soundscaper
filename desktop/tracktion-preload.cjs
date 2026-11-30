/* SPDX-License-Identifier: AGPL-3.0-only */

const { contextBridge, ipcRenderer } = require('electron');
const projectLostChannel = 'soundscaper-tracktion:project-lost';
const effectAuthoringChannel = 'soundscaper-tracktion:effect-authoring';
const vamp = (kind, fields) => ipcRenderer.invoke('soundscaper-tracktion:vamp', { kind, ...fields });

contextBridge.exposeInMainWorld('soundscaperTracktionVamp', Object.freeze({
	describe: () => vamp('describe'),
	grant: () => vamp('grant'),
	revoke: () => vamp('revoke'),
	addRoot: () => vamp('addRoot'),
	addStandardRoot: (rootId) => vamp('addStandardRoot', { rootId }),
	removeRoot: (rootId) => vamp('removeRoot', { rootId }),
	scan: (rootId) => vamp('scan', { rootId }),
	cancelScan: () => vamp('cancelScan'),
	allow: (installationId, allowed) => vamp('allow', { installationId, allowed }),
	select: (installationId) => vamp('select', { installationId }),
	listNativeVampAnalyzers: () => vamp('list'),
	startNativeVampAnalyzer: (value) => vamp('start', { value }),
	configureNativeVampAnalyzer: (value) => vamp('configure', { value }),
	pushNativeVampAnalyzerPcm: (value) => vamp('pushPcm', { value }),
	finishNativeVampAnalyzer: (value) => vamp('finish', { value }),
	cancelNativeVampAnalyzer: (value) => vamp('cancel', { value }),
}));

contextBridge.exposeInMainWorld('soundscaperTracktion', Object.freeze({
	request: (command) => ipcRenderer.invoke('soundscaper-tracktion:project-request', command),
	checkSavedPlaybackEffects: (effects) => ipcRenderer.invoke('soundscaper-tracktion:saved-effect-availability', effects),
	effectAuthoring: Object.freeze({
		catalog: () => ipcRenderer.invoke(effectAuthoringChannel, { kind: 'catalog' }),
		scan: () => ipcRenderer.invoke(effectAuthoringChannel, { kind: 'scan' }),
		initialize: ({ installationId, sampleRate }) => ipcRenderer.invoke(effectAuthoringChannel, { kind: 'initialize', installationId, sampleRate }),
		parameters: ({ identity, sampleRate, bytes }) => ipcRenderer.invoke(effectAuthoringChannel, { kind: 'parameters', identity, sampleRate, bytes }),
		updateParameters: ({ identity, sampleRate, bytes, changes }) =>
			ipcRenderer.invoke(effectAuthoringChannel, { kind: 'updateParameters', identity, sampleRate, bytes, changes }),
		vendor: Object.freeze({
			open: ({ identity, sampleRate, bytes }) => ipcRenderer.invoke(effectAuthoringChannel, { kind: 'openVendorWindow', identity, sampleRate, bytes }),
			close: (id, save) => ipcRenderer.invoke(effectAuthoringChannel, { kind: 'closeVendorWindow', id, save }),
		}),
	}),
	beginPlaybackArchive: (request) => ipcRenderer.invoke('soundscaper-tracktion:playback-archive:begin', request),
	writePlaybackArchive: (request) => ipcRenderer.invoke('soundscaper-tracktion:playback-archive:write', request),
	finishPlaybackArchive: (id) => ipcRenderer.invoke('soundscaper-tracktion:playback-archive:finish', id),
	abortPlaybackArchive: (id) => ipcRenderer.invoke('soundscaper-tracktion:playback-archive:abort', id),
	beginRenderArchive: (request) => ipcRenderer.invoke('soundscaper-tracktion:render-archive:begin', request),
	writeRenderArchive: (request) => ipcRenderer.invoke('soundscaper-tracktion:render-archive:write', request),
	finishRenderArchive: (id) => ipcRenderer.invoke('soundscaper-tracktion:render-archive:finish', id),
	abortRenderArchive: (id) => ipcRenderer.invoke('soundscaper-tracktion:render-archive:abort', id),
	readRenderFile: (request) => ipcRenderer.invoke('soundscaper-tracktion:render-file:read', request),
	releaseRenderFile: (id) => ipcRenderer.invoke('soundscaper-tracktion:render-file:release', id),
	openCapture: (request) => ipcRenderer.invoke('soundscaper-tracktion:open-capture', request),
	midiAudition: (request) => ipcRenderer.invoke('soundscaper-tracktion:midi-audition', request),
	readCapture: (request) => ipcRenderer.invoke('soundscaper-tracktion:read-capture', request),
	closeCapture: (id) => ipcRenderer.invoke('soundscaper-tracktion:close-capture', id),
	onProjectLost: (listener) => {
		const receive = (_event, sessionId, message) => {
			// The main process retains the window's clipboard after a peer exits.
			if (typeof sessionId === 'string' && typeof message === 'string') listener(sessionId, message, true);
		};
		ipcRenderer.on(projectLostChannel, receive);
		return () => { ipcRenderer.removeListener(projectLostChannel, receive); };
	},
}));
