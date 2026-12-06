/* SPDX-License-Identifier: AGPL-3.0-only */
import { raceAbortableRead } from '../../foundation/abort-race.ts';
import { amrStorageFormat } from '../amr/amr-storage.ts';
import { openPcmWorkerSession } from '../audio-import/pcm-worker-session.ts';
import type { StreamedAudioImportSession } from '../browser-streamed-audio-import.ts';
import { makePcmWorkerInput, PCM_WORKER_COPIED_INPUT_LIMIT_BYTES } from '../audio-import/pcm-worker-input.ts';
import { selectedRangeDescriptorForBlob } from '../desktop-selected-range-blob.ts';
import type { LegacyAudioImportFormat } from './legacy-audio-profile.ts';
import type { LegacyAudioImportRequest } from './legacy-audio-import-protocol.ts';

const MIME_TYPES: Readonly<Record<LegacyAudioImportFormat, string>> = Object.freeze({
	aac: 'audio/aac', amr: 'audio/amr', ac3: 'audio/ac3', eac3: 'audio/eac3', dts: 'audio/vnd.dts',
	mlp: 'audio/vnd.dolby.mlp', truehd: 'audio/vnd.dolby.mlp', 'mpeg-audio': 'audio/mpeg',
	'atrac-aea': 'audio/x-aea', 'atrac-wav': 'audio/wav', 'atrac-oma': 'audio/x-oma', aptx: 'audio/aptx', 'aptx-hd': 'audio/aptx-hd',
	g722: 'audio/g722', 'g723-1': 'audio/g723', g726: 'audio/g726-32', g726le: 'audio/aal2-g726-32', g729: 'audio/g729',
	'wma-pro': 'audio/x-ms-wma', 'voice-wav': 'audio/wav', ape: 'audio/ape',
});

export async function openLegacyAudioImport(file: Blob, format: LegacyAudioImportFormat, signal?: AbortSignal): Promise<StreamedAudioImportSession> {
	if (format !== 'ape' || file.size <= PCM_WORKER_COPIED_INPUT_LIMIT_BYTES || !selectedRangeDescriptorForBlob(file)) {
		return openLegacyAudioWorker(await makePcmWorkerInput(file, signal), format, signal);
	}
	const { stageSelectedApeAudio } = await import('./ape-audio-staging.ts');
	const staged = await stageSelectedApeAudio(file, signal);
	try {
		return await openLegacyAudioWorker(staged.blob, format, signal, () => { void staged.remove().catch(() => undefined); });
	} catch (error) {
		await staged.remove().catch(() => undefined);
		throw error;
	}
}

async function openLegacyAudioWorker(input: Blob | ArrayBuffer, format: LegacyAudioImportFormat,
	signal?: AbortSignal, onDispose?: () => void): Promise<StreamedAudioImportSession> {
	const mimeType = await detectedMimeType(format, input, signal);
	signal?.throwIfAborted();
	const request: LegacyAudioImportRequest = { type: 'open', input, format };
	return openPcmWorkerSession(() => new Worker(new URL('./legacy-audio-import-worker.ts', import.meta.url), { type: 'module' }),
		request, mimeType, { signal, onDispose, transfer: input instanceof ArrayBuffer ? [input] : [] });
}

async function detectedMimeType(format: LegacyAudioImportFormat, input: Blob | ArrayBuffer, signal?: AbortSignal): Promise<string> {
	if (format !== 'amr') return MIME_TYPES[format];
	const header = input instanceof Blob
		? new Uint8Array(await raceAbortableRead(() => input.slice(0, 9).arrayBuffer(), signal))
		: new Uint8Array(input, 0, Math.min(input.byteLength, 9));
	return amrStorageFormat(header) === 'amr-wb' ? 'audio/amr-wb' : MIME_TYPES.amr;
}
