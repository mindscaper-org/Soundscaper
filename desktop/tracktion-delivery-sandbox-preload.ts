/* SPDX-License-Identifier: AGPL-3.0-only */

import { contextBridge, ipcRenderer } from 'electron';
import { readClosedDomainRecord } from '../src/common/foundation/closed-domain-value.ts';
import {
	SOUNDSCAPER_DELIVERY_MAIN_CHANNELS as channels, SOUNDSCAPER_DELIVERY_WORKER_PORT_CHANNEL,
} from './soundscaper-delivery-main-channels.ts';

contextBridge.exposeInMainWorld('soundscaperTracktionDelivery', Object.freeze({
	selectDestination: () => ipcRenderer.invoke(channels.selectRoot),
	reauthorizeDestination: (value: unknown) => ipcRenderer.invoke(channels.reauthorizeRoot, value),
	currentProjectIdentity: (value: unknown) => ipcRenderer.invoke(channels.projectIdentity, value),
	enqueueBatch: (value: unknown) => ipcRenderer.invoke(channels.enqueueBatch, value),
	list: (value: unknown = {}) => ipcRenderer.invoke(channels.list, value),
	events: (value: unknown = {}) => ipcRenderer.invoke(channels.events, value),
	pause: () => ipcRenderer.invoke(channels.pause),
	resume: () => ipcRenderer.invoke(channels.resume),
	reorder: (value: unknown) => ipcRenderer.invoke(channels.reorder, value),
	cancel: (value: unknown) => ipcRenderer.invoke(channels.cancel, value),
	retry: (value: unknown) => ipcRenderer.invoke(channels.retry, value),
}));

window.addEventListener('message', (event: MessageEvent<unknown>) => {
	const value = event.data;
	if (event.source !== window || !value || typeof value !== 'object'
		|| !('type' in value) || value.type !== 'soundscaper-persistent-delivery-worker-connect-v1') return;
	try {
		const { request } = readClosedDomainRecord(value, 'Delivery worker request', ['type', 'request']);
		const control = readClosedDomainRecord(request, 'Delivery worker claim', ['currentAuthority', 'jobId']);
		if (event.ports.length !== 1) throw new TypeError('A delivery worker requires one MessagePort.');
		ipcRenderer.postMessage(SOUNDSCAPER_DELIVERY_WORKER_PORT_CHANNEL, control, [...event.ports]);
	} catch {
		for (const port of event.ports) port.close();
	}
});
