/* SPDX-License-Identifier: AGPL-3.0-only */

import { readClipLoop } from '../../../audio-clip-loop.ts';
import { hasMidiClipData } from '../../../midi-model.ts';
import { readWaveformPcmWindow } from '../../source/waveform-analysis.ts';
import type { EngineChunkSourceInput, EngineSourceBufferInput } from '../../../engine/public-api.ts';
import type { EffectAudioProject } from './effect-audio-service-types.ts';

const EXACT_RANGE_PCM = new WeakSet<readonly Float32Array[]>();

/** Only this renderer's owned neutral PCM supports arbitrary exact frame slicing. */
export function canSliceSimpleDryTrackPcm(channels: readonly Float32Array[]): boolean {
	return EXACT_RANGE_PCM.has(channels);
}

/** Admit only a neutral, same-rate stereo clip; every richer graph uses the engine. */
export async function renderSimpleDryTrackPcm(project: EffectAudioProject, sourceBuffers: EngineSourceBufferInput,
	trackId: string, startFrame: number, endFrame: number, channelCount: number,
	requestedClipIds: readonly string[] | null = null, signal: AbortSignal | null = null, sourceChunkProviders?: EngineChunkSourceInput): Promise<Float32Array[] | null> {
	signal?.throwIfAborted();
	if (channelCount !== 2 || project.masterChannels !== 2 || !Number.isSafeInteger(startFrame)
		|| startFrame < 0 || !Number.isSafeInteger(endFrame) || endFrame <= startFrame
		|| nonempty(project.trackFolders) || nonempty(project.automationLanes)
		|| (project.metadata as { adm?: unknown } | undefined)?.adm) return null;
	const track = project.tracks.find((candidate) => candidate.id === trackId);
	if (!track || track.type !== 'audio' || (track.gain ?? 1) !== 1 || (track.pan ?? 0) !== 0
		|| track.mute || track.solo || nonempty(track.effects) || nonempty(track.envelope)
		|| track.audioFreeze != null) return null;
	const trackIds = new Set(track.clipIds);
	if (trackIds.size !== track.clipIds?.length) return null;
	const scope = requestedClipIds?.length ? new Set(requestedClipIds) : null;
	const clipById = new Map<string, EffectAudioProject['clips'][number]>();
	let clip: EffectAudioProject['clips'][number] | undefined;
	for (const candidate of project.clips) {
		if (!trackIds.has(candidate.id)) continue;
		clipById.set(candidate.id, candidate);
		if (scope && !scope.has(candidate.id)) continue;
		// Missing scalar bounds may hide a canonical musical or sequence clip.
		const { timelineStartFrame, durationFrames } = candidate;
		if (typeof timelineStartFrame !== 'number' || typeof durationFrames !== 'number') return null;
		if (timelineStartFrame < endFrame && timelineStartFrame + durationFrames > startFrame) {
			if (clip) return null;
			clip = candidate;
		}
	}
	if (!clip || hasMidiClipData(clip)) return null;
	const duration = clip.durationFrames!;
	const clipStart = clip.timelineStartFrame!;
	const sourceStart = clip.sourceStartFrame ?? 0;
	if (!Number.isSafeInteger(duration) || duration <= 0 || !Number.isSafeInteger(clipStart) || clipStart < 0
		|| !Number.isSafeInteger(sourceStart) || sourceStart < 0 || clip.kind && clip.kind !== 'audio'
		|| (clip.sourceDurationFrames ?? duration) !== duration || clip.reversed || clip.inverted
		|| (clip.gain ?? 1) !== 1 || (clip.fadeInFrames ?? 0) !== 0 || (clip.fadeOutFrames ?? 0) !== 0
		|| nonempty(clip.envelope) || clip.warpMap != null || clip.anchor === 'musical'
		|| (clip.pitchCents ?? 0) !== 0 || (clip.speedRatio ?? 1) !== 1 || clip.linkPitchAndTempo
		|| clip.stretchToTempo || readClipLoop(clip)) return null;
	// A wider track route can downmix even when the selected source is stereo.
	const sourceWidths = new Map<string, number | undefined>();
	for (const clipId of trackIds) {
		const authored = clipById.get(clipId);
		if (!authored) return null;
		sourceWidths.set(authored.sourceId, undefined);
	}
	for (const source of project.sources) if (sourceWidths.has(source.id)) sourceWidths.set(source.id, source.channelCount);
	for (const width of sourceWidths.values()) if (width !== 1 && width !== 2) return null;
	const buffers = sourceBuffers as ReadonlyMap<unknown, AudioBuffer>;
	const buffer = typeof buffers.get === 'function' ? buffers.get(clip.sourceId)
		: (sourceBuffers as Readonly<Record<string, AudioBuffer>>)[clip.sourceId];
	const from = Math.max(startFrame, clipStart);
	const to = Math.min(endFrame, clipStart + duration);
	const offset = sourceStart + from - clipStart;
	const destination = from - startFrame;
	const count = to - from;
	let samples: Float32Array[];
	let inputOffset = offset;
	if (buffer) {
		if (buffer.sampleRate !== project.sampleRate || buffer.numberOfChannels !== 2 || buffer.length < sourceStart + duration || typeof buffer.getChannelData !== 'function') return null;
		samples = [buffer.getChannelData(0), buffer.getChannelData(1)];
	} else {
		const providers = sourceChunkProviders as ReadonlyMap<string, import('../../../engine/types.ts').EngineChunkSource> | undefined;
		const provider = providers && (typeof providers.get === 'function' ? providers.get(clip.sourceId)
			: (sourceChunkProviders as Readonly<Record<string, import('../../../engine/types.ts').EngineChunkSource>>)[clip.sourceId]);
		if (!provider || provider.sampleRate !== project.sampleRate || provider.channelCount !== 2 || provider.frameCount < sourceStart + duration) return null;
		samples = await readWaveformPcmWindow(provider, { startFrame: offset, endFrame: offset + count }, signal ? { signal } : {});
		signal?.throwIfAborted(); inputOffset = 0;
	}
	const outputFrames = endFrame - startFrame;
	const ownsSelection = !buffer && count === outputFrames;
	const output = ownsSelection ? samples : Array.from({ length: 2 }, () => new Float32Array(outputFrames));
	let lastYield = performance.now();
	for (let channel = 0; channel < 2; channel += 1) {
		const input = samples[channel]!;
		const target = output[channel]!;
		for (let frame = 0; frame < count; frame += 65_536) {
			const frames = Math.min(65_536, count - frame);
			for (let index = 0; index < frames; index += 1) {
				const sample = input[inputOffset + frame + index]!;
				// Native graphs differ in signed-zero and subnormal handling across engines.
				if (!Number.isFinite(sample) || (sample === 0 ? Object.is(sample, -0)
					: sample < 2 ** -126 && sample > -(2 ** -126))) return null;
			}
			if (!ownsSelection) target.set(input.subarray(inputOffset + frame, inputOffset + frame + frames), destination + frame);
			if (performance.now() - lastYield >= 4) {
				await new Promise<void>((resolve) => setTimeout(resolve, 0));
				signal?.throwIfAborted();
				lastYield = performance.now();
			}
		}
	}
	signal?.throwIfAborted();
	EXACT_RANGE_PCM.add(output);
	return output;
}

function nonempty(value: unknown): boolean {
	return value != null && (!Array.isArray(value) || value.length > 0);
}
