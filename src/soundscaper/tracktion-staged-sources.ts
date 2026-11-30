/* SPDX-License-Identifier: AGPL-3.0-only */

import type { EngineSourceBufferInput } from '../common/editor/engine/public-api.ts';
import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import type { SoundscaperProject } from './editor-project-validation.ts';

/** Borrow the PCM held by an in-memory render project for the duration of its archive stream. */
export function tracktionStagedSourceStore(store: AudioEditorProjectStore, project: SoundscaperProject,
	buffers: EngineSourceBufferInput): AudioEditorProjectStore {
	const readers = new Map(project.sources.map(source => {
		const buffer: AudioBuffer | undefined = buffers instanceof Map
			? buffers.get(source.id) : (buffers as Readonly<Record<string, AudioBuffer>>)[source.id];
		if (source.kind !== 'audio' || !source.storageKey || source.chunkFrames <= 0 || !buffer || buffer.length !== source.frameCount
			|| buffer.numberOfChannels !== source.channelCount || buffer.sampleRate !== source.sampleRate) {
			throw new Error(`The Tracktion render source ${source.id} disagrees with its staged PCM.`);
		}
		const planes = Array.from({ length: buffer.numberOfChannels }, (_, channel) => buffer.getChannelData(channel));
		return [source.storageKey, { planes, frames: source.frameCount, chunkFrames: source.chunkFrames }] as const;
	}));
	if (readers.size !== project.sources.length) throw new Error('Tracktion render source keys must be unique.');
	return Object.assign(Object.create(store) as AudioEditorProjectStore, {
		async *readSourceChunks(key: string, { signal }: Readonly<{ signal?: AbortSignal }> = {}) {
			const source = readers.get(key);
			if (!source) throw new Error(`The Tracktion render source ${key} is absent.`);
			for (let start = 0; start < source.frames; start += source.chunkFrames) {
				signal?.throwIfAborted();
				const frames = Math.min(source.chunkFrames, source.frames - start);
				yield { index: start / source.chunkFrames, frames, channels: source.planes.map(plane => plane.subarray(start, start + frames)) };
			}
		},
	});
}
