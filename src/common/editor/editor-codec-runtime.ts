/* SPDX-License-Identifier: AGPL-3.0-only */

import { raceAbortableRead } from '../foundation/abort-race.ts';
import { createBrowserAudioCodecRuntime, type BrowserAudioCodecRuntimeOptions } from './browser-audio-codec-runtime.ts';
import { sndfilePcmContainerMimeType } from './sndfile-pcm-input.ts';

/** Browser composition. Desktop Vite builds replace this exact module. */
export function createEditorCodecRuntime(options: BrowserAudioCodecRuntimeOptions = {}) {
	return createBrowserAudioCodecRuntime({ ...options, async openSndfileImport(file, signal) {
		// Cloning a selected-range Blob would drop its access to the original bytes.
		const prototype: unknown = Object.getPrototypeOf(file);
		if (typeof Worker !== 'function' || file.size < 12
			|| (prototype !== Blob.prototype && (typeof File !== 'function' || prototype !== File.prototype))) return null;
		const header = await raceAbortableRead(() => file.slice(0, 12).arrayBuffer(), signal);
		const mimeType = sndfilePcmContainerMimeType(new Uint8Array(header), file.size);
		if (!mimeType) return null;
		const { openBrowserSndfileImport } = await import('./sndfile/browser-sndfile-import.ts');
		return await openBrowserSndfileImport(file, mimeType, signal);
	} });
}
