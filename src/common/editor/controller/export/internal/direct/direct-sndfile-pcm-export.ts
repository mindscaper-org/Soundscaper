/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	desktopSndfilePcmBytes, DESKTOP_AUDIO_STREAM_MAXIMUM_PACKET_FRAMES,
	type DesktopSndfilePcmPlan,
} from '../../../../../../../desktop/desktop-audio-stream-contract.ts';
import { DESKTOP_AUDIO_CODEC_INPUT_LIMIT_BYTES } from '../../../../../../../desktop/desktop-audio-codec-operation-contract.ts';
import { tryDesktopSndfilePcm } from '../../../../desktop-sndfile-pcm-transfer.ts';
import { LARGE_AUDIO_DURATION_SECONDS } from '../../../../large-audio-policy.ts';
import { resolveAudioEditorDesktopBridge } from '../../../../file-service.js';
import { writeInterleavedFloat32Pcm } from '../../../../interleaved-float32-pcm.ts';
import type { DesktopAudioStreamCommandBridge } from '../../../../desktop-audio-stream-encoder.ts';
import type { DirectPcmDestination } from './direct-pcm-export.ts';

interface DirectSndfileOptions {
	readonly channels: readonly Float32Array[];
	readonly options: Readonly<Record<string, unknown>>;
	readonly format: string;
	readonly frameCount: number;
	readonly maximumOutputBytes: number;
	readonly destination: DirectPcmDestination;
	readonly assertActive: () => void;
	readonly signal: AbortSignal;
}

export async function tryDirectSndfilePcm(options: DirectSndfileOptions): Promise<number | null> {
	const plan = nativePcmPlan(options);
	if (!plan) return null;
	const bridge = resolveAudioEditorDesktopBridge();
	const command: unknown = bridge?.runDesktopAudioCodecStreamCommand;
	if (typeof command !== 'function') return null;
	const send: DesktopAudioStreamCommandBridge = async value => await Reflect.apply(command, bridge, [value]);
	const { assertActive, signal, destination } = options;
	const encoded = await tryDesktopSndfilePcm(plan, send, {
		frameCount: plan.frameCount, sampleRate: plan.sampleRate, channelCount: plan.channelCount,
		assertCurrent: assertActive, signal,
		async readPcm(write) {
			for (let start = 0; start < plan.frameCount;) {
				const frames = Math.min(plan.frameCount - start, DESKTOP_AUDIO_STREAM_MAXIMUM_PACKET_FRAMES);
				const bytes = new Uint8Array(frames * plan.channelCount * 4);
				writeInterleavedFloat32Pcm(bytes, options.channels.map(channel => channel.subarray(start, start + frames)), {
					frameCount: frames, nonFinite: 'preserve',
				});
				await write(bytes);
				start += frames;
			}
		},
		write: async bytes => await destination.write(bytes),
	});
	if (!encoded) return null;
	assertActive();
	await destination.close();
	return plan.maximumOutputBytes;
}

function nativePcmPlan(options: DirectSndfileOptions): DesktopSndfilePcmPlan | null {
	const { format: pcmFormat, frameCount, maximumOutputBytes, options: encoder } = options;
	const channelCount = options.channels.length;
	const { sampleRate, bitDepth, metadata, markers } = encoder;
	if (pcmFormat !== 'wav' && pcmFormat !== 'aiff' || bitDepth !== 16 && bitDepth !== 24
		|| channelCount < 1 || channelCount > 2 || typeof sampleRate !== 'number'
		|| !Number.isSafeInteger(sampleRate) || sampleRate < 8000 || sampleRate > 192000
		|| frameCount > sampleRate * LARGE_AUDIO_DURATION_SECONDS || frameCount * channelCount * 4 <= DESKTOP_AUDIO_CODEC_INPUT_LIMIT_BYTES
		|| encoder.float || encoder.dither !== 'none' || encoder.aifcCompression || encoder.bext || encoder.ixml || encoder.cart
		|| encoder.preDataChunks || encoder.trailingChunks || encoder.container === 'bw64'
		|| metadata && Object.keys(metadata).length > 0 || markers && (!Array.isArray(markers) || markers.length > 0)) return null;
	const plan = { schemaVersion: 1, pcmFormat, bitDepth, frameCount, sampleRate, channelCount, maximumOutputBytes } as const;
	return maximumOutputBytes === desktopSndfilePcmBytes(plan) && maximumOutputBytes <= 0xffff_ffff ? plan : null;
}
