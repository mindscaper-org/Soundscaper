/* SPDX-License-Identifier: AGPL-3.0-only */

import { integerInRange } from './media-export-values.js';

/** Validate the target rate shared by the decoder and project model. */
export function normalizeMediaDecodeSampleRate(value: unknown = 48_000): number {
	return integerInRange(value, 8_000, 384_000, 'Decode sample rate');
}

interface MediaDecodeSettings {
	readonly sampleRate?: unknown;
	readonly channelCount?: unknown;
	readonly outputFormat?: unknown;
}

/** Build the fixed single-audio-stream decoder arguments. */
export function buildMediaFfmpegDecoderArgs(input: unknown, output: unknown, options: MediaDecodeSettings = {}): string[] {
	const sampleRate = options.sampleRate === null ? null : normalizeMediaDecodeSampleRate(options.sampleRate);
	const channelCount = options.channelCount === null ? null : integerInRange(options.channelCount ?? 2, 1, 32, 'Decode channel count');
	const outputFormat = options.outputFormat ?? 'f32le';
	if (outputFormat !== 'f32le' && outputFormat !== 'wav') throw new RangeError('Decode output format must be f32le or wav.');
	const args = ['-i', String(input), '-vn', '-map', '0:a:0'];
	if (channelCount !== null) args.push('-ac', String(channelCount));
	if (sampleRate !== null) args.push('-ar', String(sampleRate));
	args.push('-c:a', 'pcm_f32le', '-f', outputFormat, '-y', String(output));
	return args;
}
