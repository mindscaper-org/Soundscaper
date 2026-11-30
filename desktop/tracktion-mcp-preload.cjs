/* SPDX-License-Identifier: AGPL-3.0-only */

const { contextBridge, ipcRenderer } = require('electron');
const channel = 'soundscaper:v1:event:mcp-request';

contextBridge.exposeInMainWorld('soundscaperTracktionMcp', Object.freeze({
	readMcpStatus: () => ipcRenderer.invoke('soundscaper:v1:mcp:status'),
	startMcp: () => ipcRenderer.invoke('soundscaper:v1:mcp:start'),
	stopMcp: () => ipcRenderer.invoke('soundscaper:v1:mcp:stop'),
	onMcpRequest(listener) {
		if (typeof listener !== 'function') throw new TypeError('An MCP request listener is required.');
		const receive = (_event, value) => listener(value);
		ipcRenderer.on(channel, receive);
		return () => { ipcRenderer.removeListener(channel, receive); };
	},
	respondMcpRequest(value) {
		if (!value || typeof value !== 'object' || !/^[A-Za-z0-9_-]{1,128}$/u.test(value.requestId)
			|| typeof value.success !== 'boolean') throw new TypeError('Invalid MCP response.');
		const { requestId, success } = value;
		if (success) {
			const json = JSON.stringify(value.result);
			if (typeof json !== 'string' || json.length > 256 * 1024) throw new TypeError('Invalid MCP result.');
			return ipcRenderer.invoke('soundscaper:v1:mcp:response', { requestId, success, result: value.result });
		}
		if (typeof value.error !== 'string' || value.error.length > 512) throw new TypeError('Invalid MCP error.');
		return ipcRenderer.invoke('soundscaper:v1:mcp:response', { requestId, success, error: value.error });
	},
}));
