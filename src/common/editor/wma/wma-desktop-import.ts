/* SPDX-License-Identifier: AGPL-3.0-only */

import { audioStreamOperationId, audioStreamRecord, normalizeDesktopAudioStreamCommand,
	DESKTOP_AUDIO_STREAM_MAXIMUM_PACKET_BYTES, type DesktopAudioStreamCommand } from '../../../../desktop/desktop-audio-stream-contract.ts';
import { LARGE_AUDIO_FILE_BYTES, LARGE_AUDIO_PCM_CHUNK_FRAMES } from '../large-audio-policy.ts';
import type { BrowserContainerAudioSample } from '../browser-container-audio-decode.ts';
import type { StreamedAudioImportSession } from '../browser-streamed-audio-import.ts';
import type { DesktopAudioStreamCommandBridge } from '../desktop-audio-stream-encoder.ts';
import { raceAbortablePromise, raceAbortableRead } from '../../foundation/abort-race.ts';
import { assertBundledWmaSource, inspectWmaAsfHeader, UnsupportedWmaProfileError, wmaAsfHeaderByteLength } from './wma-asf.ts';
import { WMA_MIME_TYPE } from './wma-export-profile.ts';
import { readWmaPcmHeader, WMA_PCM_HEADER_BYTES } from './wma-pcm-layout.ts';

export class DesktopWmaFallbackError extends Error {
	constructor() { super('This WMA v2 file needs the external decoder.'); this.name = 'DesktopWmaFallbackError'; }
}

/** Stage selected bytes through the existing desktop audio scratch authority. */
export async function openDesktopWmaImport(
	file: Blob, bridge: DesktopAudioStreamCommandBridge, admit: () => Promise<boolean>, signal?: AbortSignal,
): Promise<StreamedAudioImportSession> {
	const assertCurrent = () => signal?.throwIfAborted();
	const readFile = async (offset: number, length: number): Promise<Uint8Array<ArrayBuffer>> => {
		const bytes = new Uint8Array(await raceAbortableRead(() => file.slice(offset, offset + length).arrayBuffer(), signal));
		assertCurrent();
		if (bytes.byteLength !== length) throw new Error('The WMA source changed while reading.');
		return bytes;
	};
	const headerBytes = wmaAsfHeaderByteLength(await readFile(0, 30));
	const source = inspectWmaAsfHeader(await readFile(0, headerBytes + 50), file.size);
	const maximumOutputBytes = Math.ceil((source.durationSeconds + 1) * source.sampleRate) * source.channelCount * 4 + WMA_PCM_HEADER_BYTES;
	try {
		assertBundledWmaSource(source);
		if (file.size > LARGE_AUDIO_FILE_BYTES || maximumOutputBytes > LARGE_AUDIO_FILE_BYTES) {
			throw new UnsupportedWmaProfileError('The WMA file exceeds the bundled import limits.');
		}
		if (!await raceAbortableRead(admit, signal)) throw new UnsupportedWmaProfileError('The built-in WMA decoder is unavailable.');
	} catch (error) {
		if (source.tag === 0x161 && error instanceof UnsupportedWmaProfileError) throw new DesktopWmaFallbackError();
		throw error;
	}
	const send = async (command: DesktopAudioStreamCommand) => bridge(normalizeDesktopAudioStreamCommand(command));
	assertCurrent();
	const beginning = send({ type: 'begin-wma-decode', plan: {
		schemaVersion: 1, inputBytes: file.size, maximumOutputBytes,
	} }).then(value => audioStreamOperationId(audioStreamRecord(value, ['operationId']).operationId));
	let operationId: string;
	try { operationId = await raceAbortablePromise(beginning, signal); }
	catch (error) {
		// A cancelled renderer can stop waiting before main hands out the lease.
		if (signal?.aborted) void beginning.then(id => send({ type: 'delete', operationId: id })).catch(() => undefined);
		throw error;
	}
	const lifetime = new AbortController();
	const activeSignal = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
	const active = (command: DesktopAudioStreamCommand) => raceAbortableRead(() => send(command), activeSignal);
	let disposed = false, started = false;
	let cleaning: Promise<unknown> | undefined;
	const dispose = (): void => {
		if (disposed) return;
		disposed = true;
		signal?.removeEventListener('abort', dispose);
		lifetime.abort(new DOMException('The WMA PCM session is closed.', 'AbortError'));
		cleaning = send({ type: 'delete', operationId });
		void cleaning.catch(() => undefined);
	};
	signal?.addEventListener('abort', dispose, { once: true });
	try {
		assertCurrent();
		for (let offset = 0; offset < file.size;) {
			const bytes = await readFile(offset, Math.min(DESKTOP_AUDIO_STREAM_MAXIMUM_PACKET_BYTES, file.size - offset));
			const acknowledgement = audioStreamRecord(await active({ type: 'write', operationId, offset, bytes }), ['offset']);
			offset += bytes.byteLength;
			if (acknowledgement.offset !== offset) throw new Error('The WMA scratch input offset changed.');
			assertCurrent();
		}
		const output = audioStreamRecord(await active({ type: 'execute', operationId }), ['byteLength']);
		assertCurrent();
		const byteLength = Number(output.byteLength);
		if (!Number.isSafeInteger(byteLength) || byteLength > maximumOutputBytes || byteLength < WMA_PCM_HEADER_BYTES + 4) {
			throw new Error('The WMA scratch output length is invalid.');
		}
		const { sampleRate, channelCount, frameCount } = readWmaPcmHeader(await read(0, WMA_PCM_HEADER_BYTES), byteLength);
		if (sampleRate !== source.sampleRate || channelCount !== source.channelCount) throw new Error('The WMA source geometry changed.');
		return Object.freeze({
			sampleRate, channelCount, durationSeconds: frameCount / sampleRate, timelineOrigin: 0, mimeType: WMA_MIME_TYPE,
			async *samples(): AsyncGenerator<BrowserContainerAudioSample> {
				activeSignal.throwIfAborted();
				if (started) throw new Error('The WMA PCM session is already in use.');
				started = true;
				try {
					for (let start = 0; start < frameCount;) {
						const frames = Math.min(LARGE_AUDIO_PCM_CHUNK_FRAMES, frameCount - start);
						const bytes = await read(WMA_PCM_HEADER_BYTES + start * channelCount * 4, frames * channelCount * 4);
						const pcm = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
						yield {
							timestamp: start / sampleRate, duration: frames / sampleRate,
							sampleRate, numberOfChannels: channelCount, numberOfFrames: frames,
							copyTo(destination, options) {
								const offset = options.frameOffset ?? 0;
								for (let frame = 0; frame < (options.frameCount ?? frames - offset); frame++) {
									const interleaved = (offset + frame) * channelCount + options.planeIndex;
									destination[frame] = pcm.getFloat32(interleaved * 4, true);
								}
							},
							close() {},
						};
						start += frames;
					}
				} finally { dispose(); }
			},
			dispose,
		});
	} catch (error) {
		dispose();
		if (signal?.aborted) throw signal.reason;
		const [cleanup] = await Promise.allSettled([cleaning]);
		if (cleanup?.status === 'rejected') {
			throw new AggregateError([error, cleanup.reason], 'The WMA import and cleanup failed.', { cause: error });
		}
		throw error;
	}

	async function read(offset: number, maximumBytes: number): Promise<Uint8Array> {
		const bytes = await active({ type: 'read', operationId, offset, maximumBytes });
		activeSignal.throwIfAborted();
		if (!(bytes instanceof Uint8Array) || bytes.byteLength !== maximumBytes) throw new Error('The WMA PCM range is incomplete.');
		return bytes;
	}
}
