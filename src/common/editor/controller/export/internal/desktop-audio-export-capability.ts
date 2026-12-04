/* SPDX-License-Identifier: AGPL-3.0-only */

/** Exact desktop codec gate run after export planning and before rendering. */

import type {
	DesktopAudioCodecCapabilityQuery,
	DesktopAudioCodecCapabilityResult,
} from '../../../../../../desktop/desktop-audio-codec-capability-contract.ts';
import { DESKTOP_AUDIO_CODEC_FORMATS, type DesktopAudioCodecFormat } from '../../../../../../desktop/desktop-audio-codec-operation-contract.ts';
import {
	desktopAudioCodecCapabilityReason,
	queryDesktopAudioCodecCapability,
} from '../../../desktop-audio-codec-capabilities.ts';
import { encodeDesktopAudioSettings, type DesktopAudioEncodingFields } from '../../../desktop-audio-encode-settings.ts';
import {
	DESKTOP_MAIN_AUDIO_CODEC_RUNTIME_MARKER,
	isDesktopMainAudioCodecRuntime,
} from '../../../desktop-main-audio-codec-runtime-marker.ts';

interface DesktopAudioExportPlan {
	readonly format: unknown;
	readonly sampleRate: unknown;
	readonly channelCount: unknown;
	readonly encoding?: DesktopAudioEncodingFields;
}

interface DesktopAudioExportCodecRuntime {
	readonly [DESKTOP_MAIN_AUDIO_CODEC_RUNTIME_MARKER]: true;
	desktopAudioCodecCapabilities(query: DesktopAudioCodecCapabilityQuery): Promise<DesktopAudioCodecCapabilityResult>;
}

const FORMATS = new Set<string>(DESKTOP_AUDIO_CODEC_FORMATS);

export async function assertDesktopAudioExportCapability(
	runtime: unknown,
	planValue: DesktopAudioExportPlan,
	signal?: AbortSignal,
): Promise<void> {
	if (!isDesktopMainAudioCodecRuntime(runtime)) return;
	const { format, sampleRate, channelCount, encoding } = planValue ?? {};
	if (typeof format !== 'string' || !FORMATS.has(format)) return;
	if (!Number.isSafeInteger(sampleRate) || !Number.isSafeInteger(channelCount)) {
		throw new TypeError('The planned desktop audio export geometry is invalid.');
	}
	const codecFormat = format as DesktopAudioCodecFormat;
	const query = (runtime as Partial<DesktopAudioExportCodecRuntime>).desktopAudioCodecCapabilities;
	if (typeof query !== 'function') {
		throw new Error(desktopAudioCodecCapabilityReason('configure-external-ffmpeg'));
	}
	const capability = await queryDesktopAudioCodecCapability(
		(request) => Reflect.apply(query, runtime, [request]),
		{
			operation: 'audio-encode', format: codecFormat,
			sampleRate: Number(sampleRate), channelCount: Number(channelCount),
			settings: encodeDesktopAudioSettings(codecFormat, encoding ?? {}),
		}, signal,
	);
	if (!capability.available) throw new Error(desktopAudioCodecCapabilityReason(capability.reason));
}
