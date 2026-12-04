/* SPDX-License-Identifier: AGPL-3.0-only */

import { raceAbortableRead } from '../../../../foundation/abort-race.ts';

export type WavContainerSignature = 'RIFF' | 'RIFX' | 'RF64' | 'BW64' | null;

type WavFilePredicate = (file: unknown) => boolean;
type WavInspector<Result> = (file: unknown, options?: Readonly<{ signal?: AbortSignal }>) => Promise<Result>;

interface SliceableFile {
	readonly slice: (start: number, end: number) => unknown;
}

interface BlobSlice {
	readonly arrayBuffer: () => Promise<ArrayBuffer>;
}

export async function inspectWavContainerSignature(
	file: unknown,
	signal?: AbortSignal,
): Promise<WavContainerSignature> {
	signal?.throwIfAborted();
	if (!isSliceableFile(file)) return null;
	try {
		const part = file.slice(0, 12);
		if (!isBlobSlice(part)) return null;
		const buffer = await raceAbortableRead(() => part.arrayBuffer(), signal);
		if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== 12) return null;
		const bytes = new Uint8Array(buffer);
		if (String.fromCharCode(...bytes.subarray(8)) !== 'WAVE') return null;
		const signature = String.fromCharCode(...bytes.subarray(0, 4));
		return signature === 'RIFF' || signature === 'RIFX' || signature === 'RF64' || signature === 'BW64'
			? signature
			: null;
	} catch {
		signal?.throwIfAborted();
		return null;
	}
}

export async function inspectWavForImport<Result>(
	file: unknown,
	isWavFile: WavFilePredicate,
	inspectWav: WavInspector<Result>,
	signature: WavContainerSignature,
	signal?: AbortSignal,
): Promise<Result | null> {
	signal?.throwIfAborted();
	if (!isSliceableFile(file) || (!signature && !isWavFile(file))) return null;
	try {
		return await raceAbortableRead(() => inspectWav(file, { signal }), signal);
	} catch (error) {
		signal?.throwIfAborted();
		if (signature === 'RF64' || signature === 'BW64') throw error;
		return null;
	}
}

function isSliceableFile(value: unknown): value is SliceableFile {
	return typeof value === 'object' && value != null
		&& typeof (value as Readonly<{ slice?: unknown }>).slice === 'function';
}

function isBlobSlice(value: unknown): value is BlobSlice {
	return typeof value === 'object' && value != null
		&& typeof (value as Readonly<{ arrayBuffer?: unknown }>).arrayBuffer === 'function';
}
