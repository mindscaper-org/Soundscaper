/* SPDX-License-Identifier: AGPL-3.0-only */

import { contextBridge, ipcRenderer } from 'electron';
import { createAssistancePreloadV1 } from './assistance-preload-v1.mjs';

if (process.isMainFrame) {
	contextBridge.exposeInMainWorld('soundscaperTracktionModels', createAssistancePreloadV1(ipcRenderer, undefined));
}
