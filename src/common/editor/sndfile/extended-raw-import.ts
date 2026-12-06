/* SPDX-License-Identifier: AGPL-3.0-only */

import { sndfileExportWord, sndfileMaximumChannels, type SndfileByteOrder, type SndfileSampleFormat } from '../sndfile-formats.ts';
import { transcodeSndfile } from './sndfile-transcode.ts';

export async function prepareExtendedRawImport(file: File, options: Readonly<{
	sampleFormat: SndfileSampleFormat;
	byteOrder: SndfileByteOrder;
	sampleRate: number;
	channelCount: number;
	offsetBytes: number;
	signal: AbortSignal;
}>): Promise<Readonly<{ file: File; cleanup: () => Promise<void> }>> {
	const { offsetBytes, sampleFormat, sampleRate, channelCount, byteOrder, signal } = options;
	const maxChannels = sndfileMaximumChannels('raw', sampleFormat);
	if (!Number.isSafeInteger(offsetBytes) || offsetBytes < 0 || offsetBytes >= file.size) throw new RangeError('The raw audio offset is outside the file.');
	if (!Number.isSafeInteger(sampleRate) || sampleRate < 1 || sampleRate > 384_000) throw new RangeError('The raw audio sample rate is out of range.');
	if (!Number.isSafeInteger(channelCount) || channelCount < 1 || channelCount > maxChannels) throw new RangeError('The raw audio channel count is out of range.');
	const input = file.slice(offsetBytes);
	const frameBytes = channelCount * (sampleFormat === 'float64' ? 8 : 1);
	if (['int8', 'float64', 'alaw', 'ulaw'].includes(sampleFormat) && input.size % frameBytes !== 0) {
		throw new RangeError('Raw audio data must contain complete interleaved frames.');
	}
	const result = await transcodeSndfile({ input,
		inputFormat: { word: sndfileExportWord('raw', sampleFormat, byteOrder), sampleRate, channelCount },
		outputWord: sndfileExportWord('rf64', 'float32'), mimeType: 'audio/wav',
		maximumBytes: input.size * 64 + 128 * 1024,
	}, signal);
	return { file: new File([result.blob], `${file.name.replace(/\.[^.]*$/u, '') || 'raw-audio'}.wav`, {
		type: result.mimeType, lastModified: file.lastModified,
	}), cleanup: result.cleanup };
}
