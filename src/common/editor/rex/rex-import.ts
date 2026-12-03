/* SPDX-License-Identifier: AGPL-3.0-only */

import { formatPresentationMessage } from '../../i18n/presentation-message.ts';
import { makePcmWorkerInput } from '../audio-import/pcm-worker-input.ts';
import { openPcmWorkerSession } from '../audio-import/pcm-worker-session.ts';
import { normalizeRiffMarkers } from '../riff-markers.ts';
import { invalidRex, MAX_REX_INPUT_BYTES, MAX_REX_SLICES, REX_MIME_TYPE } from './rex-container.ts';
import type { RexImportRequest } from './rex-import-worker.ts';
import type { RexLoopMetadata } from './rex-loop-metadata.ts';

/** Prepare one project-owned loop before handing PCM to the existing incremental import transaction. */
export async function prepareRexAudioImport(file: Blob, signal: AbortSignal | undefined, copy: object) {
	if (file.size < 12 || file.size > MAX_REX_INPUT_BYTES) throw invalidRex('has an unsupported size');
	const { prepareStreamedAudioImport } = await import('../browser-streamed-audio-import.ts');
	let metadata: unknown;
	const prepared = await prepareStreamedAudioImport(file, { signal, openSession: async (blob, requestSignal) => {
		const input = await makePcmWorkerInput(blob, requestSignal);
		const message: RexImportRequest = { type: 'open', input };
		return openPcmWorkerSession(() => new Worker(new URL('./rex-import-worker.ts', import.meta.url), { type: 'module' }),
			message, REX_MIME_TYPE, { signal: requestSignal, transfer: input instanceof ArrayBuffer ? [input] : [],
				onMetadata: value => { metadata = value; } });
	} });
	try {
		const loop = admitLoopMetadata(metadata, prepared.descriptor.frameCount);
		const markers = normalizeRiffMarkers(loop.sliceFrames.map((sampleOffset, index) => ({
			sampleOffset, label: formatPresentationMessage(copy, { key: 'rexSliceLabel', parameters: { number: index + 1 }, fallback: 'Slice {number}' }),
		})));
		return { ...prepared, descriptor: { ...prepared.descriptor, markers, rexLoop: loop, stream: prepared.stream } };
	} catch (error) {
		prepared.dispose();
		throw error;
	}
}

function admitLoopMetadata(value: unknown, frames: number): RexLoopMetadata {
	if (!value || typeof value !== 'object') throw invalidRex('returned missing loop information');
	const { format, tempoBpm, previewTempoBpm, sliceFrames } = value as Partial<RexLoopMetadata>;
	if ((format !== 'rex' && format !== 'rex2' && format !== 'recycle')
		|| typeof tempoBpm !== 'number' || !Number.isFinite(tempoBpm) || tempoBpm <= 0
		|| typeof previewTempoBpm !== 'number' || !Number.isFinite(previewTempoBpm) || previewTempoBpm < 20 || previewTempoBpm > 450
		|| !Array.isArray(sliceFrames) || sliceFrames.length > MAX_REX_SLICES
		|| sliceFrames.some((frame: number, index) => !Number.isSafeInteger(frame) || frame < 0 || frame >= frames
			|| index > 0 && frame <= sliceFrames[index - 1]!)) throw invalidRex('returned invalid loop information');
	return { format, tempoBpm, previewTempoBpm, sliceFrames };
}
