/* SPDX-License-Identifier: AGPL-3.0-only */
import { AAC_RATES } from '../src/common/editor/aac-export-profile.ts';

export const AAC_PACKET_FRAMES = 1_024;

export function supportsFdkAacGeometry(sampleRate: number, channelCount: number): boolean {
	return AAC_RATES.some(rate => rate === sampleRate) && Number.isSafeInteger(channelCount) && channelCount >= 1 && channelCount <= 6;
}
