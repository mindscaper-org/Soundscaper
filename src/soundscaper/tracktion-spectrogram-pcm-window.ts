/* SPDX-License-Identifier: AGPL-3.0-only */

import { raceAbortableRead } from '../common/foundation/abort-race.ts';
import type { ProductAudioMixStream } from '../common/editor/controller/export/export-snapshot-renderer.ts';
import type { SpectrogramProcessedPcm } from '../common/editor/spectrogram-processed-pcm-contract.ts';

const maximumWindowFrames = 262_144;

interface Packet {
	readonly start: number;
	readonly end: number;
	readonly channels: readonly Float32Array[];
}
interface Cursor {
	readonly stream: ProductAudioMixStream;
	readonly abort: AbortController;
	readonly reader: AsyncIterator<readonly Float32Array[]>;
	readonly packets: Packet[];
	position: number;
}

/** Keep the current FFT window and its packet boundaries in memory while Tracktion renders forward. */
export function tracktionSpectrogramPcmWindows(frameCount: number, channelCount: number, signal: AbortSignal,
	openStream: (signal: AbortSignal) => Promise<ProductAudioMixStream>): SpectrogramProcessedPcm {
	const lifetime = new AbortController();
	const sessionSignal = AbortSignal.any([signal, lifetime.signal]);
	let cursor: Cursor | undefined;
	let pending = Promise.resolve();
	let closing: Promise<void> | undefined;
	return { frameCount, readWindow, dispose };

	function readWindow(startFrame: number, endFrame: number, readSignal: AbortSignal) {
		const result = pending.then(() => read(startFrame, endFrame, AbortSignal.any([sessionSignal, readSignal])));
		pending = result.then(() => undefined, () => undefined);
		return result;
	}

	async function read(startFrame: number, endFrame: number, request: AbortSignal) {
		request.throwIfAborted();
		if (!Number.isSafeInteger(startFrame) || !Number.isSafeInteger(endFrame) || startFrame < 0 || endFrame <= startFrame
			|| endFrame > frameCount || endFrame - startFrame > maximumWindowFrames) throw new RangeError('The Tracktion spectrogram window is invalid.');
		try {
			if (cursor && startFrame < (cursor.packets[0]?.start ?? cursor.position)) await closeCursor();
			const active = cursor ??= await openCursor(request);
			while (active.packets[0] && active.packets[0].end <= startFrame) active.packets.shift();
			while (active.position < endFrame) {
				const packet = await raceAbortableRead(() => active.reader.next(), request);
				const planes = packet.done ? undefined : packet.value;
				const frames = planes?.[0]?.length ?? 0;
				if (!planes || planes.length < channelCount || frames < 1 || frames > frameCount - active.position
					|| planes.some(plane => plane.length !== frames)) throw new Error('The Tracktion spectrogram PCM is incomplete.');
				const end = active.position + frames;
				if (end > startFrame) active.packets.push({ start: active.position, end, channels: planes });
				active.position = end;
			}
			const channels = Array.from({ length: channelCount }, () => new Float32Array(endFrame - startFrame));
			for (const packet of active.packets) {
				const from = Math.max(startFrame, packet.start), to = Math.min(endFrame, packet.end);
				if (to <= from) break;
				channels.forEach((plane, index) => plane.set(packet.channels[index]!.subarray(from - packet.start, to - packet.start), from - startFrame));
			}
			request.throwIfAborted();
			return { startFrame, endFrame, channels };
		} catch (error) {
			await closeCursor();
			throw error;
		}
	}

	async function openCursor(request: AbortSignal): Promise<Cursor> {
		const abort = new AbortController();
		const cancel = () => abort.abort(request.reason);
		request.throwIfAborted();
		request.addEventListener('abort', cancel, { once: true });
		try {
			const stream = await openStream(AbortSignal.any([sessionSignal, abort.signal]));
			if (stream.frameCount !== frameCount || request.aborted) {
				await stream.dispose();
				request.throwIfAborted();
				throw new Error('The Tracktion spectrogram render has unexpected geometry.');
			}
			return { stream, abort, reader: stream.chunks[Symbol.asyncIterator](), position: 0, packets: [] };
		} finally { request.removeEventListener('abort', cancel); }
	}

	async function closeCursor(): Promise<void> {
		const active = cursor;
		cursor = undefined;
		if (!active) return;
		active.abort.abort();
		try { await active.stream.dispose(); }
		finally { await active.reader.return?.(); }
	}

	function dispose(): Promise<void> {
		lifetime.abort();
		return closing ??= pending.then(closeCursor);
	}
}
