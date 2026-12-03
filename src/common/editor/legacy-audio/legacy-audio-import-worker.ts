/* SPDX-License-Identifier: AGPL-3.0-only */
import { createLegacyAudioDecoderOpener } from './legacy-audio-codec.ts';
import { fetchLegacyAudioPayload } from './legacy-audio-payload.ts';
import { prepareMeasuredPcmDecoder } from '../audio-import/measured-pcm-decoder.ts';
import { readPcmWorkerInput } from '../audio-import/pcm-worker-input.ts';
import type { PcmWorkerResponse } from '../audio-import/pcm-worker-session.ts';
import type { LegacyAudioImportRequest } from './legacy-audio-import-protocol.ts';

const scope = globalThis as unknown as {
	addEventListener(type: 'message', listener: (event: MessageEvent<LegacyAudioImportRequest>) => void): void;
	postMessage(message: PcmWorkerResponse, transfer: Transferable[]): void;
};
let decoder: Awaited<ReturnType<typeof prepareMeasuredPcmDecoder>> | null = null;
let pending = false;

scope.addEventListener('message', ({ data }) => { void execute(data); });

async function execute(request: LegacyAudioImportRequest): Promise<void> {
	if (pending) return;
	pending = true;
	try {
		if (request.type === 'open' && !decoder) {
			const { format, input } = request;
			const { read, size } = readPcmWorkerInput(input);
			decoder = await prepareMeasuredPcmDecoder(await createLegacyAudioDecoderOpener(size, format, read, fetchLegacyAudioPayload));
			const { sampleRate, channelCount, frameCount } = decoder;
			scope.postMessage({ type: 'opened', sampleRate, channelCount, frameCount }, []);
		} else if (request.type === 'read' && decoder) {
			const pcm = decoder.read();
			if (pcm) scope.postMessage({ type: 'pcm', pcm }, [pcm.buffer]);
			else {
				decoder.close();
				decoder = null;
				scope.postMessage({ type: 'end' }, []);
			}
		} else throw new TypeError('The audio import worker received an invalid request.');
	} catch (error) {
		decoder?.close();
		decoder = null;
		scope.postMessage({ type: 'error', message: error instanceof Error ? error.message : String(error) }, []);
	} finally { pending = false; }
}
