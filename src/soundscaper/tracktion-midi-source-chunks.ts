/* SPDX-License-Identifier: AGPL-3.0-only */

import { AUDIO_EDITOR_PCM_CHUNK_FRAMES } from '../common/editor/pcm-chunks.js';
import type { AudioSourceLeaf } from '../common/editor/project-media-types.ts';
import { inspectWavBlobPcm } from '../common/editor/wav-import.js';
import { createWavBlobPcmChunkReader, type WavBlobPcmSource } from '../common/editor/wav-pcm-chunk-reader.ts';

export function* tracktionMidiSourceChunks(channels: readonly Float32Array[], chunkFrames: number, frameOffset: number, signal?: AbortSignal) {
	const frames = channels[0]!.length;
	for (let start = 0; start < frames; start += chunkFrames) {
		signal?.throwIfAborted();
		const length = Math.min(chunkFrames, frames - start);
		yield { index: (frameOffset + start) / chunkFrames, frames: length,
			channels: channels.map(plane => plane.subarray(start, start + length)) };
	}
}

export async function openTracktionMidiWaveChunks(source: AudioSourceLeaf, file: WavBlobPcmSource, signal?: AbortSignal) {
	const descriptor = await inspectWavBlobPcm(file, { signal });
	if (descriptor.sampleFormat !== 'float32' || descriptor.channelCount !== 2
		|| descriptor.sampleRate !== source.sampleRate || descriptor.frameCount !== source.frameCount) {
		throw new Error('Tracktion returned unexpected geometry for a generated MIDI source.');
	}
	const readFrames = Math.floor(AUDIO_EDITOR_PCM_CHUNK_FRAMES / source.chunkFrames) * source.chunkFrames;
	const reader = createWavBlobPcmChunkReader(file, { descriptor, chunkFrames: readFrames });
	return async function* chunks(readSignal?: AbortSignal) {
		for (let block = 0; block < reader.chunkCount; block++) {
			const { channels, frameOffset } = await reader.readChunk(block, { signal: readSignal });
			yield* tracktionMidiSourceChunks(channels.slice(0, source.channelCount), source.chunkFrames, frameOffset, readSignal);
		}
	};
}
