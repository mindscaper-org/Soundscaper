/* SPDX-License-Identifier: AGPL-3.0-only */

import { inspectAiffBlobPcm } from '../../../aiff-pcm-chunk-reader.ts';
import { isDesktopMainAudioCodecRuntime } from '../../../desktop-main-audio-codec-runtime-marker.ts';
import type { DesktopSndfileImport } from '../../../desktop-sndfile-import.ts';
import { maintainedAiffMimeType } from './aiff-file-identity.ts';

/** Use the maintained AIFF reader on every platform; retain desktop WAV admission. */
export async function inspectDesktopStandalonePcm(
	file: unknown,
	codecRuntime: unknown,
	wavDescriptor: unknown,
): Promise<unknown | null> {
	if (wavDescriptor) return isDesktopMainAudioCodecRuntime(codecRuntime) ? wavDescriptor : null;
	if (!maintainedAiffMimeType(file)) return null;
	return inspectAiffBlobPcm(file);
}

export async function openDesktopStandalonePcm(
	file: unknown, codecRuntime: unknown, inspected: unknown, signal?: AbortSignal,
): Promise<DesktopSndfileImport | null> {
	if (!(file instanceof Blob) || !isDesktopMainAudioCodecRuntime(codecRuntime)
		|| !('openSndfileImport' in codecRuntime) || typeof codecRuntime.openSndfileImport !== 'function') return null;
	const session: DesktopSndfileImport | null = await codecRuntime.openSndfileImport(file, signal);
	if (!session || !inspected || typeof inspected !== 'object') return session;
	const geometry = inspected as Partial<DesktopSndfileImport>;
	if (session.sampleRate === geometry.sampleRate && session.channelCount === geometry.channelCount
		&& session.frameCount === geometry.frameCount) return session;
	await session.dispose();
	return null;
}
