/* SPDX-License-Identifier: AGPL-3.0-only */

import type { SndfilePcmImport } from '../sndfile-pcm-input.ts';
import { alacCafHeader, ALAC_CAF_MIME_TYPE, buildAlacCaf } from './alac-caf.ts';
import { alacCodedChannelOrder, restoreAlacPcmChannelOrder } from './alac-channel-order.ts';
import { readAlacM4a } from './alac-m4a-reader.ts';
import { openBrowserSndfileImport } from './browser-sndfile-import.ts';
import { openStagedSndfileImport } from './stage-sndfile-import.ts';

export async function openAlacM4aImport(file: Blob, signal: AbortSignal, cloneable: boolean): Promise<SndfilePcmImport | null> {
	const movie = await readAlacM4a(file, signal);
	if (!movie) return null;
	const { channelCount, sampleRate } = movie.configuration;
	const order = alacCodedChannelOrder(channelCount);
	const open = async (caf: Blob): Promise<SndfilePcmImport | null> => {
		const decoder = await openBrowserSndfileImport(caf, 'audio/mp4', signal, {
			sampleRate, channelCount, frameCount: movie.frameCount,
			start: movie.presentation.start, length: movie.presentation.length,
		});
		if (!decoder || !order) return decoder;
		return { ...decoder, stream: options => decoder.stream({ ...options,
			onChunk: planes => options.onChunk(restoreAlacPcmChannelOrder(planes, order)),
		}) };
	};
	return cloneable ? open(buildAlacCaf(movie, file))
		: openStagedSndfileImport(file, ALAC_CAF_MIME_TYPE, signal, open, movie.ranges, alacCafHeader(movie));
}
