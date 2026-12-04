/* SPDX-License-Identifier: AGPL-3.0-only */

import { inspectEncodedAudioSampleRate } from '../../../../audio-file-metadata.js';
import {
	decodeImportedVideoAudio,
	type ImportedVideoAudioBuffer,
	type ImportedVideoDecodedAudio,
	type ImportedVideoPlanarAudio,
} from '../video-import-audio-decode.ts';

interface ProbeMetadata {
	readonly width: number;
	readonly height: number;
	readonly durationSeconds: number;
}

interface ProbeExtractor {
	readonly metadata: ProbeMetadata;
	dispose(): void;
}

export interface ChangedContentVideoCandidateRuntime {
	createAudioEditorVideoFrameExtractor(file: Blob, options?: Readonly<{ signal?: AbortSignal }>): PromiseLike<ProbeExtractor> | ProbeExtractor;
	readonly engine: Readonly<{
		decodeAudioData(bytes: ArrayBuffer, options: Readonly<{ sampleRate: number; signal?: AbortSignal }>): PromiseLike<ImportedVideoAudioBuffer>;
	}>;
	readonly ffmpeg: Readonly<{
		decode(file: Blob, options: Readonly<{ sampleRate: number; signal?: AbortSignal }>): PromiseLike<ImportedVideoPlanarAudio>;
	}>;
}

export interface ChangedContentVideoCandidateSource {
	readonly width: number;
	readonly height: number;
	readonly sampleFrameCount: number;
	readonly sampleRate: number;
}

/**
 * Admit a changed-content relink candidate against the canonical source claims.
 * The decode attempt mirrors import, so the silent-video claim keeps the same
 * epistemic standard the document's hasAudio flag was created under.
 */
export async function admitChangedContentVideoCandidate(
	file: Blob,
	source: ChangedContentVideoCandidateSource,
	runtime: ChangedContentVideoCandidateRuntime,
	options: Readonly<{ signal?: AbortSignal }> = {},
): Promise<void> {
	const { signal } = options;
	signal?.throwIfAborted();
	const extractor = await runtime.createAudioEditorVideoFrameExtractor(file, { signal });
	try {
		signal?.throwIfAborted();
		const { width, height, durationSeconds } = extractor.metadata;
		if (width !== source.width || height !== source.height) {
			throw new Error('The selected video does not match the linked source frame size.');
		}
		const durationFrames = Math.max(1, Math.round(durationSeconds * source.sampleRate));
		if (durationFrames !== source.sampleFrameCount) {
			throw new Error('The selected video does not match the linked source duration.');
		}
	} finally {
		try { extractor.dispose(); } catch { /* Disposable probe helper. */ }
	}
	signal?.throwIfAborted();
	if (await decodesAudio(file, source, runtime, signal)) {
		throw new Error('The selected video decodes audio; changed-content relink requires a silent video.');
	}
	signal?.throwIfAborted();
}

async function decodesAudio(
	file: Blob,
	{ sampleRate, sampleFrameCount }: ChangedContentVideoCandidateSource,
	runtime: ChangedContentVideoCandidateRuntime,
	signal?: AbortSignal,
): Promise<boolean> {
	let decoded: ImportedVideoDecodedAudio | null = null;
	try {
		({ decodedAudio: decoded } = await decodeImportedVideoAudio({
			file, projectSampleRate: sampleRate, durationSeconds: sampleFrameCount / sampleRate, signal,
			inspectEncodedSampleRate: inspectEncodedAudioSampleRate,
			decodeNative: (encoded, rate = sampleRate) => Promise.resolve(
				runtime.engine.decodeAudioData(encoded, { sampleRate: rate, signal }),
			),
			decodeFfmpeg: (encoded, settings) => Promise.resolve(runtime.ffmpeg.decode(encoded, settings)),
		}));
	} catch { signal?.throwIfAborted(); }
	return Boolean(decoded && (decoded.channels?.length || decoded.numberOfChannels));
}
