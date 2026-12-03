/* SPDX-License-Identifier: AGPL-3.0-only */

import { audioStreamOperationId, audioStreamRecord, normalizeDesktopAudioStreamCommand,
	DESKTOP_AUDIO_STREAM_MAXIMUM_PACKET_BYTES, type DesktopAudioStreamCommand } from '../../../desktop/desktop-audio-stream-contract.ts';
import { raceAbortablePromise, raceAbortableRead } from '../foundation/abort-race.ts';
import type { DesktopAudioStreamCommandBridge } from './desktop-audio-stream-encoder.ts';

export async function decodeDesktopVox(file: File, options: Readonly<{
	sampleRate: number; offsetBytes: number; signal: AbortSignal;
}>, bridge: DesktopAudioStreamCommandBridge): Promise<File> {
	const { offsetBytes, sampleRate, signal } = options;
	if (!Number.isSafeInteger(offsetBytes) || offsetBytes < 0 || offsetBytes >= file.size) {
		throw new RangeError('The Dialogic VOX byte offset must leave audio data to decode.');
	}
	const inputBytes = file.size - offsetBytes;
	const maximumOutputBytes = inputBytes * 4 + 44;
	const send = async (command: DesktopAudioStreamCommand) => await bridge(normalizeDesktopAudioStreamCommand(command));
	const active = async (command: DesktopAudioStreamCommand) => await raceAbortableRead(() => send(command), signal);
	signal.throwIfAborted();
	const beginning = send({ type: 'begin-vox-decode', plan: {
		schemaVersion: 1, inputBytes, maximumOutputBytes, voxSampleRate: sampleRate,
	} }).then(value => audioStreamOperationId(audioStreamRecord(value, ['operationId']).operationId));
	let operationId: string;
	try { operationId = await raceAbortablePromise(beginning, signal); }
	catch (error) {
		if (signal.aborted) void beginning.then(id => send({ type: 'delete', operationId: id })).catch(() => undefined);
		throw error;
	}
	try {
		for (let offset = 0; offset < inputBytes;) {
			const end = Math.min(inputBytes, offset + DESKTOP_AUDIO_STREAM_MAXIMUM_PACKET_BYTES);
			const bytes = new Uint8Array(await raceAbortableRead(
				() => file.slice(offsetBytes + offset, offsetBytes + end).arrayBuffer(), signal,
			));
			if (bytes.byteLength !== end - offset) throw new Error('The Dialogic VOX source changed while staging.');
			const result = audioStreamRecord(await active({ type: 'write', operationId, offset, bytes }), ['offset']);
			if (result.offset !== end) throw new Error('The Dialogic VOX scratch input offset changed.');
			offset = end;
		}
		const output = audioStreamRecord(await active({ type: 'execute', operationId }), ['byteLength']);
		if (output.byteLength !== maximumOutputBytes) throw new Error('The Dialogic VOX decoder returned an unexpected length.');
		const parts: Uint8Array<ArrayBuffer>[] = [];
		for (let offset = 0; offset < maximumOutputBytes;) {
			const maximumBytes = Math.min(maximumOutputBytes - offset, DESKTOP_AUDIO_STREAM_MAXIMUM_PACKET_BYTES);
			const bytes = await active({ type: 'read', operationId, offset, maximumBytes });
			if (!(bytes instanceof Uint8Array) || bytes.byteLength !== maximumBytes) {
				throw new Error('The Dialogic VOX output range is incomplete.');
			}
			parts.push(bytes.slice());
			offset += maximumBytes;
		}
		assertVoxWave(parts[0]!, sampleRate, inputBytes * 4);
		return new File(parts, `${file.name.replace(/\.[^.]*$/u, '') || 'raw-audio'}.wav`, {
			type: 'audio/wav', lastModified: file.lastModified,
		});
	} finally { await send({ type: 'delete', operationId }); }
}

function assertVoxWave(bytes: Uint8Array, sampleRate: number, dataBytes: number): void {
	const ascii = new TextDecoder('ascii');
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (ascii.decode(bytes.subarray(0, 4)) !== 'RIFF' || ascii.decode(bytes.subarray(8, 16)) !== 'WAVEfmt '
		|| view.getUint32(16, true) !== 16 || view.getUint16(20, true) !== 1 || view.getUint16(22, true) !== 1
		|| view.getUint32(24, true) !== sampleRate || view.getUint16(34, true) !== 16
		|| ascii.decode(bytes.subarray(36, 40)) !== 'data' || view.getUint32(40, true) !== dataBytes) {
		throw new Error('The Dialogic VOX decoder returned unexpected WAV geometry.');
	}
}
