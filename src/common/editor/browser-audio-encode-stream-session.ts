/* SPDX-License-Identifier: AGPL-3.0-only */

import { isAmrFormat, type AmrFormat } from './amr/amr-profile.ts';
import type { DedicatedAudioCodecDependencies } from './browser-dedicated-audio-codec.ts';
import { openDedicatedAudioEncodeSession, type DedicatedAudioEncodeSession, type DedicatedAudioEncodeSessionRequest } from './dedicated-audio-encode-session.ts';
import { isLegacyAudioFileFormat, legacyAudioFileEncoderFormat, normalizeLegacyAudioFileBitrate, type LegacyAudioFileFormat } from './legacy-audio/legacy-audio-export.ts';

export interface BrowserAudioEncodeStreamRequest extends Omit<DedicatedAudioEncodeSessionRequest, 'format'> {
	readonly format: DedicatedAudioEncodeSessionRequest['format'] | 'musepack' | 'ac3' | LegacyAudioFileFormat | AmrFormat;
}

interface StreamPayloadLoaders extends DedicatedAudioCodecDependencies {
	readonly loadLegacyAudioPayload?: () => Promise<Uint8Array>;
	readonly loadMusepackPayload?: () => Promise<Uint8Array>;
	readonly loadAmrPayload?: () => Promise<Uint8Array>;
	readonly loadApePayload?: () => Promise<Uint8Array>;
}

/** Audio formats available in the incremental export worker shared by both apps. */
export async function openBrowserAudioEncodeWorkerSession(
	request: BrowserAudioEncodeStreamRequest, loaders: StreamPayloadLoaders = {},
): Promise<DedicatedAudioEncodeSession> {
	const { format, frameCount, channelCount, sampleRate, settings } = request;
	if (format === 'musepack') return (await import('./musepack/musepack-runtime.ts')).openMusepackEncoder(request, loaders.loadMusepackPayload);
	const bitrateKbps = settings.bitrateKbps!;
	if (format === 'ape') {
		const { openApeEncodeSession } = await import('./ape/ape-encode-session.ts');
		return openApeEncodeSession(request, loaders.loadApePayload);
	}
	if (isAmrFormat(format)) {
		const { openBrowserAmrEncode } = await import('./amr/amr-browser-encode.ts');
		return openBrowserAmrEncode(format, sampleRate, channelCount, frameCount, bitrateKbps, loaders.loadAmrPayload);
	}
	if (format === 'g711-alaw' || format === 'g711-mulaw') {
		const { openG711WaveEncoder } = await import('./legacy-audio/g711-wave-encoder.ts');
		return withUnpatchedPrefix(openG711WaveEncoder({ format, frameCount, channelCount, sampleRate, bitrateKbps }));
	}
	if (isLegacyAudioFileFormat(format) || format === 'ac3') {
		if (format !== 'ac3') normalizeLegacyAudioFileBitrate(format, sampleRate, channelCount, bitrateKbps);
		const { openLegacyAudioEncoder } = await import('./legacy-audio/legacy-audio-codec.ts');
		const load = loaders.loadLegacyAudioPayload ?? (await import('./legacy-audio/legacy-audio-payload.ts')).fetchLegacyAudioPayload;
		const codec = format === 'ac3' ? format : legacyAudioFileEncoderFormat(format);
		return withUnpatchedPrefix(await openLegacyAudioEncoder({ format: codec, frameCount, channelCount, sampleRate, bitrateKbps }, load));
	}
	return openDedicatedAudioEncodeSession({ ...request, format }, loaders);
}

function withUnpatchedPrefix(session: Readonly<{
	write: DedicatedAudioEncodeSession['write'];
	finish: () => Uint8Array<ArrayBuffer>;
	close: () => void;
}>): DedicatedAudioEncodeSession {
	return Object.freeze({
		write: session.write,
		finish: () => ({ bytes: session.finish(), prefixPatch: new Uint8Array() }),
		close: session.close,
	});
}
