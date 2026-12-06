/* SPDX-License-Identifier: AGPL-3.0-only */

import { isDesktopMainAudioCodecRuntime } from '../../../desktop-main-audio-codec-runtime-marker.ts';
import type { WavPackImportGroupDecoder } from '../../../browser-streamed-wavpack-import.ts';
import type { createIncrementalPcmImporter } from './incremental-wav-import-service.ts';
import type { FileSizeWarningConfirmation } from '../../shared/file-size-warning.ts';
import { raceAbortableRead } from '../../../../foundation/abort-race.ts';
import { InitialAacSbrError } from '../../../aac-initial-profile-error.ts';
import type { DesktopAudioCodecRuntime } from '../../../desktop-audio-codec-runtime.ts';
import { DesktopWmaFallbackError } from '../../../wma/wma-desktop-import.ts';
import { isStreamedAudioImportFile } from '../../../streamed-audio-import-file.ts';
import { scanEncodedAudioMarkers } from '../../../encoded-audio-marker-scan.ts';
import type { EditorProjectToken } from '../../shared/lifecycle.ts';
import type { BuiltInAudioImportFormat } from '../../../legacy-audio/legacy-audio-import-admission.ts';

export const STANDALONE_AUDIO_IMPORT_FALLBACK = Symbol('standalone audio import');

export async function importStreamedAudioFile(
	file: Blob,
	options: Readonly<{ signal?: AbortSignal; confirmFileSizeWarning?: FileSizeWarningConfirmation; rescueMarkers?: boolean; legacyAudio?: BuiltInAudioImportFormat | null }>,
	codec: WavPackImportGroupDecoder & Pick<DesktopAudioCodecRuntime, 'openWmaImport'>,
	metadata: unknown,
	importPcm: ReturnType<typeof createIncrementalPcmImporter>,
	assertCurrent: () => void,
	projectToken?: EditorProjectToken,
	reportProgress?: (value: number) => void,
): Promise<unknown> {
	const { prepareStreamedAudioImport } = await import('../../../browser-streamed-audio-import.ts');
	const markerScan = options.rescueMarkers ? await scanEncodedAudioMarkers(file, options.signal) : null;
	assertCurrent();
	const desktop = isDesktopMainAudioCodecRuntime(codec);
	const prepared = await prepareStreamedAudioImport(file, {
		signal: options.signal, legacyAudio: options.legacyAudio, reviewedFallback: !desktop, desktop, desktopCodec: desktop ? codec : undefined,
		confirmFileSizeWarning: options.confirmFileSizeWarning, assertCurrent,
	}).catch((error: unknown): typeof STANDALONE_AUDIO_IMPORT_FALLBACK => {
		if (error instanceof DesktopWmaFallbackError) return STANDALONE_AUDIO_IMPORT_FALLBACK;
		throw error;
	});
	if (prepared === STANDALONE_AUDIO_IMPORT_FALLBACK) return prepared;
	try {
		const sourceMetadata = markerScan?.metadataWarnings?.length && metadata && typeof metadata === 'object'
			? { ...metadata, warnings: [...metadataWarnings(metadata), ...markerScan.metadataWarnings] } : metadata;
		return await importPcm(file, { ...prepared.descriptor, stream: prepared.stream, ...(markerScan ? { markers: markerScan.markers } : {}) }, options,
			sourceMetadata, { requireChunkStream: true }, { assertCurrent, projectToken, reportProgress });
	} catch (error) {
		options.signal?.throwIfAborted(); assertCurrent();
		// importPcm has already rolled back its writer. Only a first-frame
		// SBR/PS profile mismatch may retain an opaque file's old native path.
		if (error instanceof InitialAacSbrError && !isStreamedAudioImportFile(file)) {
			const { hasOpaqueIsoAacIdentity } = await raceAbortableRead(() => import('../../../opaque-iso-audio-import-identity.ts'), options.signal);
			if (await hasOpaqueIsoAacIdentity(file, options.signal)) {
				options.signal?.throwIfAborted(); assertCurrent(); return STANDALONE_AUDIO_IMPORT_FALLBACK;
			}
		}
		throw error;
	} finally { prepared.dispose(); }
}

function metadataWarnings(value: object): readonly unknown[] {
	const warnings = (value as Readonly<{ warnings?: unknown }>).warnings;
	return Array.isArray(warnings) ? warnings : [];
}
