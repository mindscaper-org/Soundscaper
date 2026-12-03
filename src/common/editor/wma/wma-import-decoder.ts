/* SPDX-License-Identifier: AGPL-3.0-only */

import { prepareMeasuredPcmDecoder } from '../audio-import/measured-pcm-decoder.ts';
import type { WmaDecodeSession } from './wma-codec.ts';

/** Measure the exact WMA programme frames for browser publication. */
export async function prepareWmaImportDecoder(open: () => Promise<WmaDecodeSession>): Promise<WmaDecodeSession & { readonly frameCount: number }> {
	const decoder = await prepareMeasuredPcmDecoder(open);
	return Object.freeze({ ...decoder, durationSeconds: decoder.frameCount / decoder.sampleRate });
}
