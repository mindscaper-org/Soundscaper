/* SPDX-License-Identifier: AGPL-3.0-only */

import { isSd2ExportSampleFormat, SD2_EXPORT_PROFILE } from '../../../../sd2-export-profile.ts';
import { prepareDirectWavDestination } from './direct-wav-export.ts';
import type { DirectPcmPreparation } from './direct-pcm-export.ts';

type DirectWavArguments = Parameters<typeof prepareDirectWavDestination>;
type Request = Readonly<Record<string, unknown>>;

/** Use the regular WAV render stream as the private input to the native two-fork publisher. */
export function sd2ExportTransportSettings(settings: Request, desktop: boolean): Request {
	if (settings?.format !== 'sd2') return settings;
	if (!desktop || settings.saveTarget !== undefined || typeof settings.saveToFile === 'function') {
		throw new TypeError('Sound Designer II export requires a desktop save dialog.');
	}
	if ((settings.mode != null && settings.mode !== 'mix') || settings.embedChapters === true) {
		throw new RangeError('Sound Designer II export supports a single PCM mix.');
	}
	const sampleFormat = settings.sampleFormat
		?? (settings.bitDepth == null ? SD2_EXPORT_PROFILE.defaults.sampleFormat : `int${String(settings.bitDepth)}`);
	if (!isSd2ExportSampleFormat(sampleFormat)) throw new RangeError('Sound Designer II export requires 16-bit or 24-bit PCM.');
	return { ...settings, format: 'wav', mode: 'mix', sampleFormat, bitDepth: Number(sampleFormat.slice(3)), floatingPoint: false, metadata: {} };
}

export async function prepareDirectSd2Destination(
	fileService: DirectWavArguments[0], plan: DirectWavArguments[1],
	settings: DirectWavArguments[2], signal: AbortSignal,
): Promise<DirectPcmPreparation> {
	const prepared = await prepareDirectWavDestination({
		prepareSave: request => fileService.prepareSave?.({
			...request,
			purpose: 'audio-sd2',
			suggestedName: String(request.suggestedName).replace(/\.wav$/iu, '.sd2'),
			mimeType: SD2_EXPORT_PROFILE.mimeType,
		}),
	}, plan, settings, signal);
	if (!prepared.destination && !prepared.cancelled) throw new Error('The desktop Sound Designer II save stream is unavailable.');
	return prepared;
}

export function sd2PublishedMix(plan: Readonly<{ outputFrames: number; channelCount: number; encoding: Readonly<{ bitDepth?: number }> }>) {
	return { mimeType: SD2_EXPORT_PROFILE.mimeType, size: plan.outputFrames * plan.channelCount * (Number(plan.encoding.bitDepth) / 8) };
}
