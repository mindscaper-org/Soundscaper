/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	audioStreamOperationId, audioStreamRecord, DESKTOP_AUDIO_STREAM_MAXIMUM_PACKET_BYTES,
	type DesktopAudioStreamCommand, type DesktopSndfilePcmPlan,
} from '../../../desktop/desktop-audio-stream-contract.ts';
import { raceAbortablePromise, raceAbortableRead } from '../foundation/abort-race.ts';
import type { DesktopAudioStreamCommandBridge } from './desktop-audio-stream-encoder.ts';

export interface SndfilePcmTransfer {
	readonly frameCount: number;
	readonly sampleRate: number;
	readonly channelCount: number;
	readonly signal?: AbortSignal;
	readonly readPcm: (write: (pcm: Uint8Array) => Promise<void>) => Promise<void>;
	readonly write: (encoded: Uint8Array) => Promise<void>;
	readonly assertCurrent: () => void;
}

/** Stage bounded PCM without touching the publication destination until encoding succeeds. */
export async function tryDesktopSndfilePcm(
	plan: DesktopSndfilePcmPlan, send: DesktopAudioStreamCommandBridge, transfer: SndfilePcmTransfer,
): Promise<boolean> {
	transfer.assertCurrent();
	const beginning = Promise.resolve(send({ type: 'begin-sndfile-pcm', plan })).then(value =>
		value == null ? null : audioStreamOperationId(audioStreamRecord(value, ['operationId']).operationId));
	let operationId: string | null;
	try { operationId = await raceAbortablePromise(beginning, transfer.signal); }
	catch (error) {
		if (transfer.signal?.aborted) {
			void beginning.then(id => id && send({ type: 'delete', operationId: id })).catch(() => undefined);
		}
		throw error;
	}
	if (operationId === null) {
		transfer.assertCurrent();
		return false;
	}
	const active = async (value: DesktopAudioStreamCommand) => await raceAbortableRead(() => send(value), transfer.signal);
	const id = operationId;
	try {
		transfer.assertCurrent();
		let inputOffset = 0;
		await transfer.readPcm(async (bytes) => {
			transfer.assertCurrent();
			const result = audioStreamRecord(await active({ type: 'write', operationId: id, offset: inputOffset, bytes }), ['offset']);
			inputOffset += bytes.byteLength;
			if (result.offset !== inputOffset) throw new Error('The native PCM scratch input offset changed.');
		});
		transfer.assertCurrent();
		const result = audioStreamRecord(await active({ type: 'execute', operationId: id }), ['byteLength']);
		if (result.byteLength !== plan.maximumOutputBytes) throw new Error('The native PCM export length did not match its plan.');
		for (let offset = 0; offset < plan.maximumOutputBytes;) {
			transfer.assertCurrent();
			const maximumBytes = Math.min(plan.maximumOutputBytes - offset, DESKTOP_AUDIO_STREAM_MAXIMUM_PACKET_BYTES);
			const output = await active({ type: 'read', operationId: id, offset, maximumBytes });
			if (!(output instanceof Uint8Array) || output.byteLength !== maximumBytes) {
				throw new Error('The native PCM export range is incomplete.');
			}
			transfer.assertCurrent();
			await transfer.write(output);
			offset += maximumBytes;
		}
	} catch (error) {
		const failures = [error];
		try { await send({ type: 'delete', operationId: id }); }
		catch (cleanupError) { failures.push(cleanupError); }
		if (failures.length > 1) {
			throw new AggregateError(failures, 'Native PCM export and scratch cleanup failed.', { cause: error });
		}
		throw error;
	}
	await send({ type: 'delete', operationId: id });
	return true;
}
