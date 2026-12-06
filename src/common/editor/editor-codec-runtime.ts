/* SPDX-License-Identifier: AGPL-3.0-only */

import { createBrowserAudioCodecRuntime, type BrowserAudioCodecRuntimeOptions } from './browser-audio-codec-runtime.ts';

/** Browser composition. Desktop Vite builds replace this exact module. */
export function createEditorCodecRuntime(options: BrowserAudioCodecRuntimeOptions = {}) {
	return createBrowserAudioCodecRuntime({ ...options, async openSndfileImport(file, signal) {
		const { openFileSndfileImport } = await import('./sndfile/open-file-sndfile-import.ts');
		return await openFileSndfileImport(file, signal);
	} });
}
