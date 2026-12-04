/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	audioStreamOperationId, audioStreamRecord, DESKTOP_AUDIO_STREAM_MAXIMUM_PACKET_BYTES,
	DESKTOP_AUDIO_STREAM_MAXIMUM_PCM_BYTES, DESKTOP_SNDFILE_PCM_HEADER_BYTES, type DesktopAudioStreamCommand,
} from '../../../desktop/desktop-audio-stream-contract.ts';
import { raceAbortablePromise, raceAbortableRead } from '../foundation/abort-race.ts';
import { sndfilePcmContainerMimeType, type SndfilePcmImport } from './sndfile-pcm-input.ts';
import type { DesktopAudioStreamCommandBridge } from './desktop-audio-stream-encoder.ts';

export async function openDesktopSndfileImport(
	file: Blob, send: DesktopAudioStreamCommandBridge, signal: AbortSignal,
): Promise<SndfilePcmImport | null> {
	if (!Number.isSafeInteger(file.size) || file.size < 12 || file.size > DESKTOP_AUDIO_STREAM_MAXIMUM_PCM_BYTES) return null;
	const readSource = async (start: number, end: number) => {
		const bytes = new Uint8Array(await raceAbortableRead(() => file.slice(start, end).arrayBuffer(), signal));
		if (bytes.byteLength !== end - start) throw new Error('The PCM original changed while staging.');
		return bytes;
	};
	const mimeType = sndfilePcmContainerMimeType(await readSource(0, 12), file.size);
	if (!mimeType) return null;
	const maximumOutputBytes = Math.min(file.size * 4, DESKTOP_AUDIO_STREAM_MAXIMUM_PCM_BYTES) + DESKTOP_SNDFILE_PCM_HEADER_BYTES;
	const beginning = Promise.resolve(send({ type: 'begin-sndfile-decode', plan: {
		schemaVersion: 1, inputBytes: file.size, maximumOutputBytes, pcmDecode: true,
	} })).then(value => value == null ? null : audioStreamOperationId(audioStreamRecord(value, ['operationId']).operationId));
	let operationId: string | null;
	try { operationId = await raceAbortablePromise(beginning, signal); }
	catch (error) {
		if (signal.aborted) void beginning.then(id => id && send({ type: 'delete', operationId: id })).catch(() => undefined);
		throw error;
	}
	if (operationId === null) return null;
	const id = operationId;
	const lifetime = new AbortController();
	const activeSignal = AbortSignal.any([signal, lifetime.signal]);
	const active = async (command: DesktopAudioStreamCommand, requestSignal = activeSignal) =>
		await raceAbortableRead(() => send(command), requestSignal);
	const read = async (offset: number, maximumBytes: number, requestSignal = activeSignal) => {
		const data = await active({ type: 'read', operationId: id, offset, maximumBytes }, requestSignal);
		if (!(data instanceof Uint8Array) || data.byteLength !== maximumBytes) throw new Error('The native PCM range is incomplete.');
		return data;
	};
	let cleanup: Promise<void> | undefined;
	const dispose = async () => {
		signal.removeEventListener('abort', onAbort);
		lifetime.abort(new DOMException('The native PCM session is closed.', 'AbortError'));
		await (cleanup ??= Promise.resolve().then(async () => { await send({ type: 'delete', operationId: id }); })
			.catch((error: unknown) => { cleanup = undefined; throw error; }));
	};
	const onAbort = () => { void dispose().catch(() => undefined); };
	signal.addEventListener('abort', onAbort, { once: true });
	const failAndDispose = async (error: unknown, requestSignal: AbortSignal): Promise<never> => {
		if (requestSignal.aborted) {
			onAbort();
			throw requestSignal.reason;
		}
		const [result] = await Promise.allSettled([dispose()]);
		if (result?.status === 'rejected') {
			throw new AggregateError([error, result.reason], 'The PCM import and scratch cleanup failed.', { cause: error });
		}
		throw error;
	};
	try {
		signal.throwIfAborted();
		for (let offset = 0; offset < file.size;) {
			const end = Math.min(file.size, offset + DESKTOP_AUDIO_STREAM_MAXIMUM_PACKET_BYTES);
			const bytes = await readSource(offset, end);
			const result = audioStreamRecord(await active({ type: 'write', operationId: id, offset, bytes }), ['offset']);
			if (result.offset !== end) throw new Error('The native PCM scratch input offset changed.');
			offset = end;
		}
		const { byteLength } = audioStreamRecord(await active({ type: 'execute', operationId: id }), ['byteLength']);
		if (byteLength === 1 && (await read(0, 1))[0] === 0) {
			await dispose();
			return null;
		}
		const bytes = await read(0, DESKTOP_SNDFILE_PCM_HEADER_BYTES);
		const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		const sampleRate = header.getUint32(4, true);
		const channelCount = header.getUint32(8, true);
		const frameCount = Number(header.getBigUint64(12, true));
		const frameBytes = channelCount * 4;
		if (header.getUint32(0) !== 0x5343504d || sampleRate < 1 || channelCount < 1 || channelCount > 32
			|| !Number.isSafeInteger(frameCount) || frameCount < 1 || DESKTOP_SNDFILE_PCM_HEADER_BYTES + frameCount * frameBytes !== byteLength
			|| byteLength > maximumOutputBytes) throw new Error('The native PCM geometry is invalid.');
		return Object.freeze({ sampleRate, channelCount, frameCount, mimeType, dispose,
			async stream(options: Parameters<SndfilePcmImport['stream']>[0]) {
				if (!Number.isSafeInteger(options.chunkFrames) || options.chunkFrames < 1) throw new RangeError('PCM chunk size must be a positive frame count.');
				const packetFrames = Math.floor(DESKTOP_AUDIO_STREAM_MAXIMUM_PACKET_BYTES / frameBytes);
				const requestSignal = options.signal ? AbortSignal.any([activeSignal, options.signal]) : activeSignal;
				const assertCurrent = () => { requestSignal.throwIfAborted(); options.assertCurrent?.(); };
				try {
					for (let start = 0; start < frameCount;) {
						assertCurrent();
						const frames = Math.min(options.chunkFrames, frameCount - start);
						const channels = Array.from({ length: channelCount }, () => new Float32Array(frames));
						for (let offset = 0; offset < frames;) {
							assertCurrent();
							const length = Math.min(packetFrames, frames - offset);
							const data = await read(DESKTOP_SNDFILE_PCM_HEADER_BYTES + (start + offset) * frameBytes, length * frameBytes, requestSignal);
							const pcm = new DataView(data.buffer, data.byteOffset, data.byteLength);
							channels.forEach((plane, channel) => {
								for (let frame = 0; frame < length; frame++) plane[offset + frame] = pcm.getFloat32(frame * frameBytes + channel * 4, true);
							});
							offset += length;
						}
						assertCurrent();
						await options.onChunk(channels);
						start += frames;
					}
				} catch (error) { return await failAndDispose(error, requestSignal); }
			},
		});
	} catch (error) {
		if (cleanup) throw error;
		return await failAndDispose(error, signal);
	}
}
