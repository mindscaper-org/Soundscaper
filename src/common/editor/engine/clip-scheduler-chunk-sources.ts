/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	addNode,
	connect,
	onTransientNodeRelease,
	setParam,
	type AudioNodeArray,
} from './audio-node-utils.ts';
import { throwIfAborted } from './async-utils.ts';
import type {
	EngineChunkReadValue,
	EngineChunkReadContext,
	EngineChunkSource,
} from './types.ts';

export interface ClipGainChain {
	readonly input: GainNode;
	readonly fadeInGain: GainNode;
	readonly fadeOutGain: GainNode;
	readonly clipGain: GainNode;
}

const idleGainChains = new WeakMap<BaseAudioContext, ClipGainChain[]>();
const MAXIMUM_IDLE_GAIN_CHAINS = 16;

/** One chain can be leased to a source at a time, including when loop iterations overlap. */
export function connectLiveClipGainChain(context: BaseAudioContext, source: AudioNode, destination: AudioNode,
	transientNodes: Set<AudioNode>): ClipGainChain {
	let idle = idleGainChains.get(context);
	if (!idle) { idle = []; idleGainChains.set(context, idle); }
	const chain = idle.pop() ?? buildClipGainChain(context);
	const gains = [chain.fadeInGain, chain.fadeOutGain, chain.clipGain];
	// Retire the source before its leased gains when disposing in reverse order.
	transientNodes.delete(source);
	for (const node of gains) transientNodes.add(node);
	transientNodes.add(source);
	onTransientNodeRelease(source, () => {
		for (const node of gains) {
			transientNodes.delete(node);
			node.disconnect();
		}
		if (context.state === 'closed' || idle.length >= MAXIMUM_IDLE_GAIN_CHAINS) return;
		for (const node of gains) {
			node.gain.cancelScheduledValues?.(0);
			setParam(node.gain, 1, context.currentTime);
		}
		idle.push(chain);
	});
	connectClipGainChain(chain, destination);
	connect(source, chain.input);
	return chain;
}

/** The per-clip fade and gain chain both the streamed and offline routes hang a clip on. */
export function createClipGainChain(
	context: BaseAudioContext,
	trackInput: AudioNode,
	allNodes: AudioNodeArray | Set<AudioNode>,
): ClipGainChain {
	const chain = buildClipGainChain(context);
	for (const node of [chain.fadeInGain, chain.fadeOutGain, chain.clipGain]) addNode(allNodes, node);
	connectClipGainChain(chain, trackInput);
	return chain;
}

function buildClipGainChain(context: BaseAudioContext): ClipGainChain {
	const fadeInGain = context.createGain();
	const fadeOutGain = context.createGain();
	const clipGain = context.createGain();
	return { input: fadeInGain, fadeInGain, fadeOutGain, clipGain };
}

function connectClipGainChain(chain: ClipGainChain, destination: AudioNode): void {
	connect(chain.fadeInGain, chain.fadeOutGain);
	connect(chain.fadeOutGain, chain.clipGain);
	connect(chain.clipGain, destination);
}

/** Present a long source back-to-front without materializing the whole reversal. */
export function createReversedChunkSource(source: EngineChunkSource): EngineChunkSource {
	return Object.freeze({
		channelCount: source.channelCount,
		frameCount: source.frameCount,
		chunkFrames: source.chunkFrames,
		sampleRate: source.sampleRate,
		boundedReads: source.boundedReads,
		async readStorageChunk(chunkIndex: number, context: EngineChunkReadContext = {}) {
			const startFrame = chunkIndex * source.chunkFrames;
			const endFrame = Math.min(source.frameCount, startFrame + source.chunkFrames);
			if (startFrame >= endFrame) throw new RangeError(`Source storage chunk ${chunkIndex} does not exist.`);
			const physicalStart = source.frameCount - endFrame;
			const physicalEnd = source.frameCount - startFrame;
			const channels = await readChunkSourceRange(source, physicalStart, physicalEnd, context.signal);
			for (const channel of channels) channel.reverse();
			return channels;
		},
	});
}

export async function readChunkSourceRange(
	source: EngineChunkSource,
	startFrame: number,
	endFrame: number,
	signal?: AbortSignal | null,
): Promise<Float32Array[]> {
	const output = Array.from({ length: source.channelCount }, () => new Float32Array(endFrame - startFrame));
	let outputOffset = 0;
	const firstChunk = Math.floor(startFrame / source.chunkFrames);
	const lastChunk = Math.ceil(endFrame / source.chunkFrames) - 1;
	for (let chunkIndex = firstChunk; chunkIndex <= lastChunk; chunkIndex += 1) {
		throwIfAborted(signal);
		const value = await source.readStorageChunk(chunkIndex, { signal });
		const channels = chunkChannels(value);
		const chunkStart = chunkIndex * source.chunkFrames;
		const from = Math.max(startFrame, chunkStart) - chunkStart;
		const to = Math.min(endFrame, chunkStart + source.chunkFrames) - chunkStart;
		const frames = channels[0]?.length ?? 0;
		if (channels.length !== source.channelCount || frames < to
			|| channels.some(channel => !(channel instanceof Float32Array) || channel.length !== frames)) {
			throw new Error('A long-source storage chunk has invalid channel geometry.');
		}
		for (let channel = 0; channel < source.channelCount; channel += 1) {
			const values = channels[channel];
			if (!values) throw new Error('A long-source storage chunk has missing channels.');
			output[channel].set(values.subarray(from, to), outputOffset);
		}
		outputOffset += to - from;
	}
	if (outputOffset !== endFrame - startFrame) throw new Error('A long-source range is incomplete.');
	return output;
}

export function chunkChannels(value: EngineChunkReadValue): readonly Float32Array[] {
	return Array.isArray(value)
		? value as readonly Float32Array[]
		: (value as Readonly<{ channels: readonly Float32Array[] }>).channels;
}
