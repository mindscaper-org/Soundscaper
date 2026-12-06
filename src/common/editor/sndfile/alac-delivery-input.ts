/* SPDX-License-Identifier: AGPL-3.0-only */

import { inspectWavBlobPcm } from '../wav-import.js';
import { sndfileExportWord } from '../sndfile-formats.ts';
import { alacCodedChannelOrder } from './alac-channel-order.ts';

/** The editor stages its mapped export as Float32 WAV. Hand libsndfile raw frames for multichannel ALAC. */
export async function prepareAlacDeliveryInput(input: Blob, signal?: AbortSignal) {
	const wav = await inspectWavBlobPcm(input, { signal });
	const inputChannelOrder = alacCodedChannelOrder(wav.channelCount);
	if (!inputChannelOrder) return { input };
	if (wav.sampleFormat !== 'float32' || wav.blockAlign !== wav.channelCount * 4) {
		throw new RangeError('Apple Lossless multichannel export requires staged Float32 WAV.');
	}
	return {
		input: input.slice(wav.dataOffset, wav.dataOffset + wav.dataByteLength),
		inputFormat: { word: sndfileExportWord('raw', 'float32', 'little'), sampleRate: wav.sampleRate, channelCount: wav.channelCount },
		inputChannelOrder,
	};
}
