/* SPDX-License-Identifier: AGPL-3.0-only */

import type { TracktionMediaSources } from './tracktion-wav-source.ts';

export const tracktionMediaReadHeader = Int32Array.BYTES_PER_ELEMENT;
export const tracktionMediaReadLimit = 256 * 1024;

export interface TracktionMediaRequest {
	readonly mediaRead: number;
	readonly commandId?: number;
	readonly sourceId: string;
	readonly offset: number;
	readonly length: number;
	readonly response: SharedArrayBuffer;
}

export async function answerTracktionMediaRead(request: TracktionMediaRequest, sources?: TracktionMediaSources,
	reportAdvance?: () => void): Promise<void> {
	const { response, length, offset, sourceId } = request;
	if (!(response instanceof SharedArrayBuffer) || response.byteLength < tracktionMediaReadHeader
		|| response.byteLength > tracktionMediaReadHeader + tracktionMediaReadLimit) return;
	const state = new Int32Array(response, 0, 1);
	let result = -1;
	try {
		const source = sources?.get(sourceId);
		if (source && Number.isSafeInteger(length) && length > 0 && length <= response.byteLength - tracktionMediaReadHeader) {
			await source.read(offset, new Uint8Array(response, tracktionMediaReadHeader, length), undefined, () => {
				// Zero and even values are pending. Only the final store publishes PCM.
				Atomics.add(state, 0, 2);
				Atomics.notify(state, 0);
				reportAdvance?.();
			});
			result = 1;
		}
	} finally {
		Atomics.store(state, 0, result);
		Atomics.notify(state, 0);
	}
}
