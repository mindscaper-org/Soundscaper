/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import type { SourceReadOptions } from '../common/editor/storage/source-read-repository.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';

type PcmBuffer = Readonly<{ length: number; numberOfChannels: number; sampleRate: number;
	getChannelData(channel: number): Float32Array }>;
type PcmBuffers = ReadonlyMap<unknown, PcmBuffer> | Readonly<Record<string, PcmBuffer>>;

/** Borrow the PCM held by an in-memory render project for the duration of its archive stream. */
export function tracktionStagedSourceStore(store: AudioEditorProjectStore, project: SoundscaperProject,
	buffers: PcmBuffers): AudioEditorProjectStore {
	const readers = new Map(project.sources.map(source => {
		const buffer: PcmBuffer | undefined = buffers instanceof Map
			? buffers.get(source.id) : (buffers as Readonly<Record<string, PcmBuffer>>)[source.id];
		if (source.kind !== 'audio' || !source.storageKey || source.chunkFrames <= 0 || !buffer || buffer.length !== source.frameCount
			|| buffer.numberOfChannels !== source.channelCount || buffer.sampleRate !== source.sampleRate) {
			throw new Error(`The Tracktion render source ${source.id} disagrees with its staged PCM.`);
		}
		const planes = Array.from({ length: buffer.numberOfChannels }, (_, channel) => buffer.getChannelData(channel));
		const metadata = { id: source.storageKey, frameCount: source.frameCount, channelCount: source.channelCount,
			sampleRate: source.sampleRate, chunkFrames: source.chunkFrames };
		return [source.storageKey, { planes, metadata }] as const;
	}));
	if (readers.size !== project.sources.length) throw new Error('Tracktion render source keys must be unique.');
	return Object.assign(Object.create(store) as AudioEditorProjectStore, {
		async getSourceMetadata(key: string) { return readers.get(key)?.metadata ?? null; },
		async openSourceReadSession(key: string, options: SourceReadOptions = {}) {
			const source = readers.get(key);
			options.signal?.throwIfAborted();
			if (!source || (options.expectedSource && options.expectedSource !== source.metadata)) return null;
			let released = false;
			return {
				async chunk(index: number, read: SourceReadOptions = {}) {
					read.signal?.throwIfAborted();
					if (released) throw new Error('The prepared Tracktion source has been released.');
					return readChunk(source, index);
				},
				async release() { released = true; },
			};
		},
		async *readSourceChunks(key: string, { signal }: Readonly<{ signal?: AbortSignal }> = {}) {
			const source = readers.get(key);
			if (!source) throw new Error(`The Tracktion render source ${key} is absent.`);
			const count = Math.ceil(source.metadata.frameCount / source.metadata.chunkFrames);
			for (let index = 0; index < count; index++) {
				signal?.throwIfAborted();
				yield readChunk(source, index);
			}
		},
	});
}

function readChunk(source: Readonly<{ metadata: { frameCount: number; chunkFrames: number }; planes: readonly Float32Array[] }>, index: number) {
	const { frameCount, chunkFrames } = source.metadata;
	const start = index * chunkFrames;
	if (!Number.isSafeInteger(index) || index < 0 || start >= frameCount) throw new RangeError('The prepared Tracktion chunk is outside the source.');
	const frames = Math.min(chunkFrames, frameCount - start);
	return { index, frames, channels: source.planes.map(plane => plane.subarray(start, start + frames)) };
}
