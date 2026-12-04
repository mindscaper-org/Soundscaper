/* SPDX-License-Identifier: AGPL-3.0-only */

import { inspectAiffBlobPcm } from '../../../aiff-pcm-chunk-reader.ts';
import type { SndfilePcmImport } from '../../../sndfile-pcm-input.ts';
import { raceAbortablePromise } from '../../../../foundation/abort-race.ts';
import { maintainedAiffMimeType } from './aiff-file-identity.ts';

export async function prepareStandalonePcm(
	file: unknown, codecRuntime: unknown, wavDescriptor: unknown, signal?: AbortSignal,
): Promise<Readonly<{ descriptor: unknown; decoder: SndfilePcmImport | null }>> {
	let descriptor = wavDescriptor;
	let inspectionFailure: { cause: unknown } | undefined;
	if (!descriptor && maintainedAiffMimeType(file)) {
		try { descriptor = await inspectAiffBlobPcm(file, { signal }); }
		catch (cause) { inspectionFailure = { cause }; }
	}
	signal?.throwIfAborted();
	const decoder = await openSndfile(file, codecRuntime, signal);
	if (signal?.aborted) return await discardFailedStandalonePcm(decoder, signal.reason, signal);
	if (!decoder) {
		if (inspectionFailure) throw inspectionFailure.cause;
		return { descriptor, decoder };
	}
	if (descriptor && typeof descriptor === 'object') {
		const geometry = descriptor as Partial<SndfilePcmImport>;
		if (decoder.sampleRate === geometry.sampleRate && decoder.channelCount === geometry.channelCount
			&& decoder.frameCount === geometry.frameCount) return { descriptor, decoder };
		await disposeStandalonePcm(decoder, signal);
		return { descriptor, decoder: null };
	}
	try {
		if (decoder.mimeType === 'audio/wav' || decoder.mimeType === 'audio/aiff') {
			const { scanEncodedAudioMarkers } = await import('../../../encoded-audio-marker-scan.ts');
			const markers = await scanEncodedAudioMarkers(file, signal);
			return { descriptor: markers ? { ...decoder, markers: markers.markers, metadataWarnings: markers.metadataWarnings } : decoder, decoder };
		}
		return { descriptor: decoder, decoder };
	} catch (error) { return await discardFailedStandalonePcm(decoder, error, signal); }
}

export async function disposeStandalonePcm(decoder: SndfilePcmImport, signal?: AbortSignal): Promise<void> {
	await raceAbortablePromise(decoder.dispose(), signal);
}

export async function discardFailedStandalonePcm(decoder: SndfilePcmImport | null, error: unknown,
	signal?: AbortSignal): Promise<never> {
	if (!decoder) throw error;
	const [cleanup] = await Promise.allSettled([disposeStandalonePcm(decoder, signal)]);
	if (cleanup?.status === 'rejected' && !signal?.aborted
		&& cleanup.reason !== error && !(error instanceof AggregateError && error.errors.includes(cleanup.reason))) {
		throw new AggregateError([error, cleanup.reason], 'The audio import and PCM cleanup failed.', { cause: error });
	}
	throw error;
}

async function openSndfile(file: unknown, runtime: unknown, signal?: AbortSignal): Promise<SndfilePcmImport | null> {
	if (!(file instanceof Blob) || !runtime || typeof runtime !== 'object'
		|| !('openSndfileImport' in runtime) || typeof runtime.openSndfileImport !== 'function') return null;
	const opening = Promise.resolve(runtime.openSndfileImport(file, signal) as Promise<SndfilePcmImport | null>);
	try { return await raceAbortablePromise(opening, signal); }
	catch (error) {
		if (signal?.aborted) void opening.then(async (session) => { await session?.dispose(); }).catch(() => undefined);
		throw error;
	}
}
