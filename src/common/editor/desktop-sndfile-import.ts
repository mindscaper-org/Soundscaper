/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	audioStreamOperationId, audioStreamRecord, DESKTOP_AUDIO_STREAM_MAXIMUM_PACKET_BYTES,
	DESKTOP_AUDIO_STREAM_MAXIMUM_PCM_BYTES, DESKTOP_SNDFILE_PCM_HEADER_BYTES, type DesktopAudioStreamCommand,
} from '../../../desktop/desktop-audio-stream-contract.ts';
import { raceAbortablePromise, raceAbortableRead } from '../foundation/abort-race.ts';
import type { StreamedAudioImportStreamOptions } from './browser-streamed-audio-import.ts';
import type { DesktopAudioStreamCommandBridge } from './desktop-audio-stream-encoder.ts';

export interface DesktopSndfileImport {
	readonly sampleRate: number;
	readonly channelCount: number;
	readonly frameCount: number;
	readonly mimeType: string;
	stream(options: StreamedAudioImportStreamOptions): Promise<void>;
	dispose(): Promise<void>;
}

const PCM_CONTAINER_MIME_TYPES: Readonly<Record<string, string>> = {
	'.snd': 'audio/basic', 'dns.': 'audio/basic', 'fap ': 'audio/x-paris', ' paf': 'audio/x-paris',
	NIST: 'audio/x-nist', Crea: 'audio/x-voc', riff: 'audio/x-wave64', caff: 'audio/x-caf',
	MATL: 'application/x-matlab-data', PVF1: 'audio/x-pvf', '2BIT': 'audio/x-avr',
	Diam: 'audio/x-dwd', LM89: 'audio/x-txw', '53\0\0': 'audio/x-txw',
};

// Probe self-identifying audio containers that can carry linear PCM. The native
// helper checks the actual sample encoding before reading any frames.
function pcmContainerMimeType(bytes: Uint8Array, byteLength: number): string | null {
	const magic = String.fromCharCode(...bytes.subarray(0, 4));
	const form = String.fromCharCode(...bytes.subarray(8, 12));
	if (magic === 'FORM') {
		if (form === 'AIFF' || form === 'AIFC') return 'audio/aiff';
		if (form === '8SVX' || form === '16SV') return 'audio/x-svx';
	}
	if (form === 'WAVE' && ['RIFF', 'RIFX', 'RF64', 'BW64'].includes(magic)) return 'audio/wav';
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const big = view.getUint32(0);
	const little = view.getUint32(0, true);
	if ((big & 0xfffff8ff) === 0x64a30000 || (little & 0xfffff8ff) === 0x64a30000) return 'audio/x-ircam';
	if (view.getUint32(8) === 0x00020000 && big * 2 + 12 === byteLength) return 'audio/x-htk';
	if ((view.getUint32(4) === 1 && view.getUint32(8) === 1 && big === 1000)
		|| (view.getUint32(4, true) === 1 && view.getUint32(8, true) === 1 && little === 0)) return 'application/x-matlab-data';
	if (((big & 0xffff80ff) >>> 0) === 0xf07e0001) return 'audio/x-midi-sample-dump';
	if (big >>> 16 === 0x0104) return 'audio/x-mpc2k';
	return Object.hasOwn(PCM_CONTAINER_MIME_TYPES, magic) ? PCM_CONTAINER_MIME_TYPES[magic]! : null;
}

export async function openDesktopSndfileImport(
	file: Blob, send: DesktopAudioStreamCommandBridge, signal: AbortSignal,
): Promise<DesktopSndfileImport | null> {
	if (!Number.isSafeInteger(file.size) || file.size < 12 || file.size > DESKTOP_AUDIO_STREAM_MAXIMUM_PCM_BYTES) return null;
	const active = async (command: DesktopAudioStreamCommand) => await raceAbortableRead(() => send(command), signal);
	const readSource = async (start: number, end: number) => {
		const bytes = new Uint8Array(await raceAbortableRead(() => file.slice(start, end).arrayBuffer(), signal));
		if (bytes.byteLength !== end - start) throw new Error('The PCM original changed while staging.');
		return bytes;
	};
	const mimeType = pcmContainerMimeType(await readSource(0, 12), file.size);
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
	const read = async (offset: number, maximumBytes: number) => {
		const data = await active({ type: 'read', operationId: id, offset, maximumBytes });
		if (!(data instanceof Uint8Array) || data.byteLength !== maximumBytes) throw new Error('The native PCM range is incomplete.');
		return data;
	};
	let cleanup: Promise<void> | undefined;
	const dispose = () => cleanup ??= Promise.resolve(send({ type: 'delete', operationId: id })).then(() => undefined);
	let published = false;
	try {
		for (let offset = 0; offset < file.size;) {
			const end = Math.min(file.size, offset + DESKTOP_AUDIO_STREAM_MAXIMUM_PACKET_BYTES);
			const bytes = await readSource(offset, end);
			const result = audioStreamRecord(await active({ type: 'write', operationId: id, offset, bytes }), ['offset']);
			if (result.offset !== end) throw new Error('The native PCM scratch input offset changed.');
			offset = end;
		}
		const { byteLength } = audioStreamRecord(await active({ type: 'execute', operationId: id }), ['byteLength']);
		if (byteLength === 1 && (await read(0, 1))[0] === 0) return null;
		const bytes = await read(0, DESKTOP_SNDFILE_PCM_HEADER_BYTES);
		const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		const sampleRate = header.getUint32(4, true);
		const channelCount = header.getUint32(8, true);
		const frameCount = Number(header.getBigUint64(12, true));
		const frameBytes = channelCount * 4;
		if (header.getUint32(0) !== 0x5343504d || sampleRate < 1 || channelCount < 1 || channelCount > 32
			|| !Number.isSafeInteger(frameCount) || frameCount < 1 || DESKTOP_SNDFILE_PCM_HEADER_BYTES + frameCount * frameBytes !== byteLength
			|| byteLength > maximumOutputBytes) throw new Error('The native PCM geometry is invalid.');
		published = true;
		return Object.freeze({ sampleRate, channelCount, frameCount, mimeType, dispose,
			async stream(options: StreamedAudioImportStreamOptions) {
				if (!Number.isSafeInteger(options.chunkFrames) || options.chunkFrames < 1) throw new RangeError('PCM chunk size must be a positive frame count.');
				const packetFrames = Math.floor(DESKTOP_AUDIO_STREAM_MAXIMUM_PACKET_BYTES / frameBytes);
				const assertCurrent = () => { signal.throwIfAborted(); options.signal?.throwIfAborted(); options.assertCurrent?.(); };
				for (let start = 0; start < frameCount;) {
					assertCurrent();
					const frames = Math.min(options.chunkFrames, frameCount - start);
					const channels = Array.from({ length: channelCount }, () => new Float32Array(frames));
					for (let offset = 0; offset < frames;) {
						assertCurrent();
						const length = Math.min(packetFrames, frames - offset);
						const data = await read(DESKTOP_SNDFILE_PCM_HEADER_BYTES + (start + offset) * frameBytes, length * frameBytes);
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
			},
		});
	} finally { if (!published) await dispose(); }
}
