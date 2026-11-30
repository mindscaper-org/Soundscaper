/* SPDX-License-Identifier: AGPL-3.0-only */

import { contextBridge, ipcRenderer } from 'electron';
import { createBlenderPreloadBridge } from './blender-preload.ts';

contextBridge.exposeInMainWorld('soundscaperTracktionBlender', createBlenderPreloadBridge({
	invoke: (channel, value): Promise<unknown> => ipcRenderer.invoke(channel, value),
}));
