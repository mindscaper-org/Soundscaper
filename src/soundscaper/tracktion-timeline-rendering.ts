/* SPDX-License-Identifier: AGPL-3.0-only */

import type { OpenProductAudioMixStream } from '../common/editor/controller/export/export-snapshot-renderer.ts';
import { positiveInteger } from '../common/editor/engine/buffer-math.ts';
import type { ProductAudioMixRenderer } from '../common/editor/engine/product-audio-mix-renderer.ts';
import type { EnginePublicApi, EngineRenderMixOptions, EngineSourceBufferInput } from '../common/editor/engine/public-api.ts';
import { resolveRenderFrameRange, resolveRenderTailSeconds } from '../common/editor/engine/rendering-range.ts';
import type { EngineProject } from '../common/editor/engine/types.ts';

export interface TracktionTimelineRenderers {
	readonly renderTimeline?: ProductAudioMixRenderer;
	readonly openTimelineRenderStream?: OpenProductAudioMixStream;
}

/** Deliver or stream the native render without constructing an editor audio graph. */
export function tracktionTimelineRendering(getProject: () => EngineProject | null, durationFrames: () => number,
	{ renderTimeline, openTimelineRenderStream }: TracktionTimelineRenderers,
	getStagedSources: () => EngineSourceBufferInput | undefined): Pick<EnginePublicApi, 'renderMix' | 'renderMixRealtime'> {
	function request(options: EngineRenderMixOptions) {
		const project = getProject();
		if (!project) throw new Error('Load a Soundscaper project before rendering with Tracktion.');
		const { fromFrame, toFrame } = resolveRenderFrameRange(options.startFrame ?? 0, options.endFrame ?? durationFrames());
		const sampleRate = positiveInteger(project.sampleRate, 48_000);
		const tail = Math.round(resolveRenderTailSeconds(project, options.includeTail ?? false, options) * sampleRate);
		const outputFrames = positiveInteger(options.outputFrames, Math.max(1, toFrame - fromFrame + tail));
		return { project, sampleRate, range: { ...options, startFrame: fromFrame,
			endFrame: Math.min(Math.max(fromFrame + 1, toFrame), fromFrame + outputFrames), outputFrames } };
	}

	async function buffered(project: EngineProject, range: EngineRenderMixOptions) {
		const signal = range.signal ?? null;
		signal?.throwIfAborted();
		const rendered = await renderTimeline?.(project, range, signal, getStagedSources());
		signal?.throwIfAborted();
		if (!rendered) throw new Error('Tracktion cannot render this project or audio range.');
		return rendered;
	}

	return {
		async renderMix(options = {}) {
			const { project, range } = request(options);
			const rendered = await buffered(project, range);
			return {
				...rendered,
				length: rendered.frameCount,
				numberOfChannels: rendered.channels.length,
				getChannelData(channel: number) {
					const samples = rendered.channels[channel];
					if (!samples) throw new RangeError('The Tracktion render has no such channel.');
					return samples;
				},
			};
		},
		async renderMixRealtime(options = {}) {
			const { project, range, sampleRate } = request(options);
			const { onChunk } = options;
			if (typeof onChunk !== 'function') throw new TypeError('Rendering requires an audio chunk callback.');
			if (options.sampleRate !== undefined && options.sampleRate !== sampleRate) {
				throw new Error('Tracktion can stream this mix at the project sample rate.');
			}
			const chunkFrames = positiveInteger(options.chunkFrames, 4096);
			const signal = options.signal ?? new AbortController().signal;
			signal.throwIfAborted();
			const stream = await openTimelineRenderStream?.({ project, range, preferStreaming: true, signal });
			let frameCount = 0, channelCount = 0, chunkCount = 0;
			async function write(channels: readonly Float32Array[], totalFrames: number) {
				channelCount = channels.length;
				const frames = channels[0]?.length ?? 0;
				for (let offset = 0; offset < frames; offset += chunkFrames) {
					signal.throwIfAborted();
					const length = Math.min(chunkFrames, frames - offset);
					await onChunk!(channels.map(channel => channel.subarray(offset, offset + length)),
						{ sampleRate, frameOffset: frameCount, frames: length });
					frameCount += length;
					chunkCount++;
					options.onProgress?.({ frames: frameCount, totalFrames, progress: frameCount / totalFrames });
				}
			}
			if (stream) {
				try { for await (const channels of stream.chunks) await write(channels, stream.frameCount); }
				finally { await stream.dispose(); }
			} else {
				const rendered = await buffered(project, range);
				await write(rendered.channels, rendered.frameCount);
			}
			signal.throwIfAborted();
			return { sampleRate, channelCount, frameCount, chunkCount };
		},
	};
}
