/* SPDX-License-Identifier: AGPL-3.0-only */
import { LEGACY_AUDIO_COPIED_INPUT_BYTES, LEGACY_AUDIO_INPUT_BYTES, openLegacyAudioDecoder } from './legacy-audio-codec.ts';
import { fetchLegacyAudioPayload } from './legacy-audio-payload.ts';
import { prepareLegacyAudioImportDecoder } from './legacy-audio-import-decoder.ts';
import type { LegacyAudioImportRequest, LegacyAudioImportResponse } from './legacy-audio-import-protocol.ts';

const scope = globalThis as unknown as {
	addEventListener(type: 'message', listener: (event: MessageEvent<LegacyAudioImportRequest>) => void): void;
	postMessage(message: LegacyAudioImportResponse, transfer: Transferable[]): void;
};
let decoder: Awaited<ReturnType<typeof prepareLegacyAudioImportDecoder>> | null = null;
let pending = false;

scope.addEventListener('message', ({ data }) => { void execute(data); });

async function execute(request: LegacyAudioImportRequest): Promise<void> {
	if (pending) return;
	pending = true;
	try {
		if (request.type === 'open' && !decoder) {
			const { format, input } = request;
			const { read, size } = inputReader(input);
			const payload = await fetchLegacyAudioPayload();
			decoder = await prepareLegacyAudioImportDecoder(() => openLegacyAudioDecoder(size, format, read, () => Promise.resolve(payload)));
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

function inputReader(input: Blob | ArrayBuffer): { size: number; read: (offset: number, length: number) => Uint8Array } {
	if (input instanceof Blob && input.size > 0 && input.size <= LEGACY_AUDIO_INPUT_BYTES) {
		const { FileReaderSync: Reader } = globalThis as typeof globalThis & {
			FileReaderSync: new () => { readAsArrayBuffer(blob: Blob): ArrayBuffer };
		};
		const reader = new Reader();
		return { size: input.size, read: (offset, length) => new Uint8Array(reader.readAsArrayBuffer(input.slice(offset, offset + length))) };
	}
	if (input instanceof ArrayBuffer && input.byteLength > 0 && input.byteLength <= LEGACY_AUDIO_COPIED_INPUT_BYTES) {
		const bytes = new Uint8Array(input);
		return { size: bytes.byteLength, read: (offset, length) => bytes.subarray(offset, offset + length) };
	}
	throw new RangeError('The compressed audio exceeds its input bound.');
}
