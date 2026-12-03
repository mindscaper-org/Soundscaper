/* SPDX-License-Identifier: AGPL-3.0-only */

import { desktopSndfilePcmBytes } from '../../../desktop/desktop-audio-stream-contract.ts';
import { tryDesktopSndfilePcm, type SndfilePcmTransfer } from './desktop-sndfile-pcm-transfer.ts';
import type { DesktopAudioStreamCommandBridge } from './desktop-audio-stream-encoder.ts';

export function desktopSndfileG711Encoder(
	format: string, bridge: DesktopAudioStreamCommandBridge | undefined,
): ((transfer: SndfilePcmTransfer) => Promise<boolean>) | undefined {
	if (!bridge || format !== 'g711-alaw' && format !== 'g711-mulaw') return undefined;
	return async (transfer) => {
		const { frameCount, sampleRate, channelCount } = transfer;
		const plan = { schemaVersion: 1, pcmFormat: format, bitDepth: 8, frameCount, sampleRate, channelCount } as const;
		return await tryDesktopSndfilePcm({ ...plan, maximumOutputBytes: desktopSndfilePcmBytes(plan) }, bridge, transfer);
	};
}
