/* SPDX-License-Identifier: AGPL-3.0-only */

import { contextBridge, ipcRenderer } from 'electron';
import { TRACKTION_ARA_DISCOVERY } from '../src/common/editor/ara-contract.ts';
import { createAraPreloadBridge } from './ara-preload.ts';

const request = (kind: string, fields?: object): Promise<unknown> => ipcRenderer.invoke(TRACKTION_ARA_DISCOVERY, { kind, ...fields });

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
