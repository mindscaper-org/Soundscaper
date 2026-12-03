/* SPDX-License-Identifier: AGPL-3.0-only */

import { inspectWmaAsfHeader, wmaAsfHeaderByteLength } from './wma-asf.ts';

export interface WmaOutputGeometry {
	readonly sampleRate: number;
	readonly frameCount: number;
	readonly channelCount: number;
	readonly signal?: AbortSignal;
}

export async function validateWmaOutput(file: Blob, expected: WmaOutputGeometry): Promise<void> {
	expected.signal?.throwIfAborted();
	const prefixLength = wmaAsfHeaderByteLength(new Uint8Array(await file.slice(0, 30).arrayBuffer()));
	const bytes = new Uint8Array(await file.slice(0, prefixLength + 50).arrayBuffer());
	expected.signal?.throwIfAborted();
	validateWmaOutputBytes(bytes, file.size, expected);
}

export function validateWmaOutputBytes(bytes: Uint8Array, size: number, expected: WmaOutputGeometry): void {
	const header = inspectWmaAsfHeader(bytes, size, { finalizedOutput: true });
	// ASF carries millisecond timestamps for the rounded source, priming, and final overlap.
	const presentedFrames = Math.ceil(expected.frameCount / 2048) * 2048 + 4096;
	const durationErrorFrames = Math.abs(header.durationSeconds * expected.sampleRate - presentedFrames);
	if (header.tag !== 0x161 || header.streamCount !== 1 || header.sampleRate !== expected.sampleRate
		|| header.channelCount !== expected.channelCount || durationErrorFrames > expected.sampleRate / 500 + 1e-6) {
		throw new Error('The WMA export does not match the requested audio geometry.');
	}
}
