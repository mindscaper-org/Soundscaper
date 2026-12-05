/* SPDX-License-Identifier: AGPL-3.0-only */

import { confirmFileSizeWarning } from './controller/shared/file-size-warning.ts';
import type { BrowserAudioCodecRuntimeSettings } from './browser-audio-codec-runtime-settings.ts';
import { isLegacyAudioFileFormat } from './legacy-audio/legacy-audio-export.ts';
import { isAmrFormat } from './amr/amr-profile.ts';

/** Add container metadata after audio validation, retaining the staged file's owner. */
export async function embedBrowserAudioChapters(
	blob: Blob,
	format: unknown,
	settings: BrowserAudioCodecRuntimeSettings,
	sampleRate: number,
	maximumOutputBytes: number,
): Promise<Blob> {
	if (format === 'musepack' || format === 'wma' || format === 'ac3' || isLegacyAudioFileFormat(String(format)) || isAmrFormat(String(format))
		|| (!settings.embeddedChapters?.length && !Object.keys(settings.metadata ?? {}).length)) return blob;
	const assertCurrent = (): void => {
		settings.signal?.throwIfAborted();
		settings.assertCurrent?.();
	};
	assertCurrent();
	const { embedAudioChapters } = await import('./audio-embedded-chapter-container.ts');
	const { isFileBackedAudioExport, registerFileBackedExport } = await import('./file-backed-audio-export.ts');
	assertCurrent();
	const result = settings.embeddedChapters?.length
		? await embedAudioChapters(blob, format, settings.embeddedChapters, sampleRate, settings.signal, settings.metadata)
		: await (await import('./audio-container-metadata.ts')).embedAudioFileMetadata(blob, format, settings.metadata, settings.signal);
	assertCurrent();
	await confirmFileSizeWarning(result.size, maximumOutputBytes, 'Compressed audio export', { ...settings, assertCurrent });
	assertCurrent();
	return isFileBackedAudioExport(blob) ? registerFileBackedExport(result) : result;
}
