/* SPDX-License-Identifier: AGPL-3.0-only */

import { throwIfAborted } from './async-utils.ts';
import type { ClipSchedulePlan } from './clip-schedule-plan.ts';
import { createReversedChunkSource, readChunkSourceRange } from './clip-scheduler-chunk-sources.ts';
import { createOfflineChunkResampleBuffer } from './offline-chunk-resample.ts';
import type { EngineChunkSource } from './types.ts';

interface CachedLoop {
	readonly source: EngineChunkSource;
	readonly key: string;
	readonly buffer: AudioBuffer;
	readonly bytes: number;
}
const MAXIMUM_BYTES = 4 * 1024 ** 2;
const MAXIMUM_ENTRIES = 32;
const buffers = new WeakMap<ReadonlyMap<unknown, EngineChunkSource>, CachedLoop[]>();

export async function materializeClipChunkLoops(plans: ClipSchedulePlan[], context: BaseAudioContext,
	signal: AbortSignal | null, sources: ReadonlyMap<unknown, EngineChunkSource> | null): Promise<void> {
	for (const [index, plan] of plans.entries()) {
		const { chunkLoopRange: range, chunkSource: source, reversed } = plan;
		if (!range || !source) continue;
		throwIfAborted(signal);
		const cache = sources && source.immutablePcm ? loopCache(sources) : null;
		const key = `${context.sampleRate}:${range.startFrame}:${range.endFrame}:${range.outputFrames}:${reversed}`;
		const existing = cache?.findIndex(entry => entry.source === source && entry.key === key) ?? -1;
		let buffer: AudioBuffer;
		if (cache && existing >= 0) {
			const entry = cache.splice(existing, 1)[0]!;
			cache.push(entry);
			buffer = entry.buffer;
		} else {
			buffer = await readLoop(context, source, range, reversed, signal);
			throwIfAborted(signal);
			if (cache) retainLoop(cache, source, key, buffer);
		}
		plans[index] = { ...plan, originalBuffer: buffer, chunkSource: null, reversed: false };
	}
}

function loopCache(sources: ReadonlyMap<unknown, EngineChunkSource>): CachedLoop[] {
	let cache = buffers.get(sources);
	if (!cache) { cache = []; buffers.set(sources, cache); }
	return cache;
}

function retainLoop(cache: CachedLoop[], source: EngineChunkSource, key: string, buffer: AudioBuffer): void {
	const bytes = buffer.length * buffer.numberOfChannels * Float32Array.BYTES_PER_ELEMENT;
	if (bytes > MAXIMUM_BYTES || cache.some(entry => entry.source === source && entry.key === key)) return;
	let total = bytes + cache.reduce((sum, entry) => sum + entry.bytes, 0);
	while (total > MAXIMUM_BYTES || cache.length >= MAXIMUM_ENTRIES) total -= cache.shift()!.bytes;
	cache.push({ source, key, buffer, bytes });
}

async function readLoop(context: BaseAudioContext, source: EngineChunkSource,
	{ startFrame, endFrame, outputFrames }: NonNullable<ClipSchedulePlan['chunkLoopRange']>,
	reversed: boolean, signal: AbortSignal | null): Promise<AudioBuffer> {
	const inputFrames = endFrame - startFrame;
	if (inputFrames === outputFrames) {
		const channels = await readChunkSourceRange(source, startFrame, endFrame, signal);
		throwIfAborted(signal);
		const buffer = context.createBuffer(channels.length, outputFrames, context.sampleRate);
		for (const [channel, samples] of channels.entries()) {
			buffer.getChannelData(channel).set(reversed ? samples.reverse() : samples);
		}
		return buffer;
	}
	const provider = reversed ? createReversedChunkSource(source) : source;
	return createOfflineChunkResampleBuffer({ context, source: provider, inputFrameCount: inputFrames,
		inputOffsetFrame: reversed ? source.frameCount - endFrame : startFrame, outputFrameCount: outputFrames, signal });
}
