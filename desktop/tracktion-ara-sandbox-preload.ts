/* SPDX-License-Identifier: AGPL-3.0-only */

import { contextBridge, ipcRenderer } from 'electron';
import { TRACKTION_ARA_DISCOVERY } from '../src/common/editor/ara-contract.ts';
import { TRACKTION_PLUGIN_FOLDERS } from '../src/common/editor/native-plugin-folders-contract.ts';
import { TRACKTION_MIDI_INSTRUMENT, TRACKTION_MIDI_PORT, TRACKTION_MIDI_PORT_EVENT, type TracktionMidiInstrumentBridge } from '../src/common/editor/tracktion-midi-instrument-contract.ts';
import { createAraPreloadBridge } from './ara-preload.ts';

const request = (kind: string, fields?: object): Promise<unknown> => ipcRenderer.invoke(TRACKTION_ARA_DISCOVERY, { kind, ...fields });
const folders = (kind: string, fields?: object): Promise<unknown> => ipcRenderer.invoke(TRACKTION_PLUGIN_FOLDERS, { kind, ...fields });
const midi = <T>(kind: string, fields?: object): Promise<T> => ipcRenderer.invoke(TRACKTION_MIDI_INSTRUMENT, { kind, ...fields });

contextBridge.exposeInMainWorld('soundscaperTracktionMidiInstrument', Object.freeze<TracktionMidiInstrumentBridge>({
	listNativePlugins: () => midi('catalog'),
	allowInstallation: (installationId, allowed) => midi('allow', { installationId, allowed }),
	selectInstallation: installationId => midi('select', { installationId }),
	openInstrument: ({ installationId, instanceId, sampleRate }) => midi('open', { installationId, instanceId, sampleRate }),
	authorizeVendorWindow: instanceId => midi('authorize-vendor', { instanceId }),
	closeInstrument: instanceId => midi('close', { instanceId }),
}));
ipcRenderer.on(TRACKTION_MIDI_PORT, (event, offer: unknown) => {
	const ports = Array.from(event.ports);
	if (ports.length !== 1) { for (const port of ports) port.close(); return; }
	window.postMessage({ type: TRACKTION_MIDI_PORT_EVENT, offer }, location.origin, ports);
});

contextBridge.exposeInMainWorld('soundscaperTracktionPluginFolders', Object.freeze({
	nativePluginAvailability: () => folders('availability'),
	nativePluginScanProgress: () => folders('progress'),
	hasScanRoots: () => folders('has-scan-roots'),
	setDiscoveryEnabled: (enabled: boolean) => folders('set-enabled', { enabled }),
	setNativePluginConsent: ({ format, action, rootId }: { format: string; action: string; rootId?: string }) =>
		folders('consent', { format, action, ...(rootId !== undefined && { rootId }) }),
	scanNativePlugins: ({ format, rootId }: { format: string; rootId: string }) => folders('scan', { format, rootId }),
}));

contextBridge.exposeInMainWorld('soundscaperTracktionAra', Object.freeze({
	ara: createAraPreloadBridge((channel, value): Promise<unknown> => ipcRenderer.invoke(channel, value)),
	nativePluginAvailability: () => request('availability'),
	listNativePlugins: () => request('inventory'),
	setNativePluginInstallationAllowed: ({ installationId, allowed }: { installationId: string; allowed: boolean }) =>
		request('allow', { installationId, allowed }),
	selectNativePluginInstallation: ({ installationId }: { installationId: string }) => request('select', { installationId }),
	applyNativeTierControl: ({ action, enabled }: { action: string; enabled: boolean }) => {
		if (action !== 'set-native-effect-discovery-enabled' || enabled !== true) throw new TypeError('Invalid ARA discovery preference.');
		return request('enable');
	},
	setNativePluginConsent: ({ format, action, rootId }: { format: string; action: string; rootId?: string }) => {
		if (format !== 'vst3') throw new TypeError('ARA uses VST3 discovery.');
		return request('consent', { action, ...(rootId !== undefined && { rootId }) });
	},
	scanNativePlugins: ({ format, rootId }: { format: string; rootId: string }) => {
		if (format !== 'vst3') throw new TypeError('ARA uses VST3 discovery.');
		return request('scan', { rootId });
	},
}));
