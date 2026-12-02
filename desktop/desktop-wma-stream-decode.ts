/* SPDX-License-Identifier: AGPL-3.0-only */

import { readSync } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { openWmaDecodeSession } from '../src/common/editor/wma/wma-codec.ts';
import { WMA_PCM_HEADER_BYTES, writeWmaPcmHeader } from '../src/common/editor/wma/wma-pcm-layout.ts';
import type { DesktopWmaDecodePlan } from './desktop-audio-stream-contract.ts';

export async function decodeDesktopWmaFile(input: FileHandle, output: FileHandle, payload: Uint8Array, plan: DesktopWmaDecodePlan): Promise<number> {
	const decoder = await openWmaDecodeSession(plan.inputBytes, (offset, length) => {
		const bytes = new Uint8Array(length);
		let total = 0;
		while (total < length) {
			const count = readSync(input.fd, bytes, total, length - total, offset + total);
			if (count < 1) throw new Error('The staged WMA input is truncated.');
			total += count;
		}
		return bytes;
	}, () => Promise.resolve(payload));
	try {
		let position = WMA_PCM_HEADER_BYTES;
		for (let pcm = decoder.read(); pcm; pcm = decoder.read()) {
			if (pcm.byteLength > plan.maximumOutputBytes - position) throw new RangeError('The WMA PCM exceeds its output bound.');
			await writeAt(output, new Uint8Array(pcm.buffer), position);
			position += pcm.byteLength;
		}
		const { sampleRate, channelCount } = decoder;
		const frameCount = (position - WMA_PCM_HEADER_BYTES) / (channelCount * 4);
		await writeAt(output, writeWmaPcmHeader(sampleRate, channelCount, frameCount), 0);
		return position;
	} finally { decoder.close(); }
}

async function writeAt(output: FileHandle, bytes: Uint8Array, offset: number): Promise<void> {
	let written = 0;
	while (written < bytes.length) {
		const result = await output.write(bytes, written, bytes.length - written, offset + written);
		if (result.bytesWritten < 1) throw new Error('The decoded WMA PCM could not be staged.');
		written += result.bytesWritten;
	}
}
