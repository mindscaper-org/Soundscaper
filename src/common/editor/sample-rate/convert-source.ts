/* SPDX-License-Identifier: AGPL-3.0-only */

import { createSampleRateConverter, SAMPLE_RATE_CONVERTER_BLOCK_FRAMES } from './converter.ts';

export function convertSourceSampleRate(channels: readonly Float32Array[], inputRate: number, outputRate: number, outputFrames: number): Float32Array[] {
	const blockFrames = Math.min(SAMPLE_RATE_CONVERTER_BLOCK_FRAMES,
		Math.floor(1_048_576 / (channels.length * Math.max(1, outputRate / inputRate))));
	const converter = createSampleRateConverter(inputRate, outputRate, channels.length, blockFrames);
	try {
		const output = channels.map(() => new Float32Array(outputFrames));
		let cursor = 0;
		function append(block: readonly Float32Array[]): void {
			for (const [channel, plane] of block.entries()) output[channel]!.set(plane, cursor);
			cursor += block[0]!.length;
		}
		for (let from = 0; from < channels[0]!.length; from += blockFrames) {
			append(converter.push(channels.map(plane => plane.subarray(from, from + blockFrames))));
		}
		append(converter.finish(outputFrames));
		return output;
	} finally {
		converter.close();
	}
}
