/* SPDX-License-Identifier: AGPL-3.0-only */

import { prepareRawPcmWaveFile, type RawPcmImportOptions, type RawPcmSampleFormat } from '../controller/import/raw-pcm-import.ts';
import type { FileSizeWarningOptions } from '../controller/shared/file-size-warning.ts';
import type { DesktopAudioStreamCommandBridge } from '../desktop-audio-stream-encoder.ts';
import type { SndfileSampleFormat } from '../sndfile-formats.ts';
import { withWebFileLoadLimitContext } from '../web-file-limit-failure.ts';

const PCM_FORMATS = new Set<string>(['uint8', 'int16', 'int24', 'int32', 'float32']);

export function isExistingRawPcmFormat(format: string): format is RawPcmSampleFormat {
	return PCM_FORMATS.has(format);
}

export async function prepareRawImportDialogFile(file: File,
	options: Omit<RawPcmImportOptions, 'sampleFormat'> & { readonly sampleFormat: SndfileSampleFormat },
	settings: FileSizeWarningOptions & { readonly signal: AbortSignal; readonly desktop?: boolean; readonly voxBridge?: DesktopAudioStreamCommandBridge | false },
): Promise<Readonly<{ file: File; cleanup?: () => Promise<void> }>> {
	const { sampleFormat } = options;
	if (sampleFormat === 'vox' && settings.voxBridge) {
		const { decodeDesktopVox } = await import('../desktop-vox-import.ts');
		return { file: await decodeDesktopVox(file, { ...options, signal: settings.signal }, settings.voxBridge) };
	}
	if (isExistingRawPcmFormat(sampleFormat)) {
		return { file: await withWebFileLoadLimitContext(() => prepareRawPcmWaveFile(file, { ...options, sampleFormat }, settings)) };
	}
	const { prepareExtendedRawImport } = await import('../sndfile/extended-raw-import.ts');
	return await prepareExtendedRawImport(file, { ...options, signal: settings.signal });
}
