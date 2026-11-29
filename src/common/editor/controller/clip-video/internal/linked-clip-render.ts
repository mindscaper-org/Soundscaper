/* SPDX-License-Identifier: AGPL-3.0-only */

import { createAudioPreviewProject } from '../../../engine/audio-preview-project.ts';
import type { ProductAudioMixRenderer } from '../../../engine/product-audio-mix-renderer.ts';
import type { EnginePublicApi } from '../../../engine/public-api.ts';
import { clipSourcePreviewWarpMap, type ClipSourceTimingProject } from '../../../clip-source-timing.ts';
import { audioBufferChannels, type AudioBufferLike } from '../../source/source-audio.ts';
import type { ClipSourcePreviewResources } from './clip-source-preview-service.ts';
import type { ClipTransformClip, ClipTransformProject, ClipTransformSource } from './clip/clip-domain-types.ts';

export async function renderProductClipAudio(renderProductAudioMix: ProductAudioMixRenderer, project: ClipTransformProject,
	clip: ClipTransformClip, source: ClipTransformSource, signal: AbortSignal): Promise<AudioBufferLike | null> {
	return renderProductPreview(renderProductAudioMix, clipRenderPreview(project, clip, source), clip.durationFrames, signal);
}

/** Bake only playback rate, direction and marker timing; clip gain and fades remain authored. */
export async function renderLinkedClipAudio(
	resources: Pick<ClipSourcePreviewResources, 'sourceBuffers' | 'sourceChunkProviders' | 'createEngine'>,
	project: ClipTransformProject,
	clip: ClipTransformClip,
	source: ClipTransformSource,
	signal: AbortSignal,
	renderProductAudioMix?: ProductAudioMixRenderer,
): Promise<AudioBufferLike> {
	signal.throwIfAborted();
	const preview = clipRenderPreview(project, clip, source);
	const productOutput = renderProductAudioMix && await renderProductPreview(renderProductAudioMix, preview, clip.durationFrames, signal);
	if (productOutput) return productOutput;
	const engine = resources.createEngine({ onState: () => {} });
	try {
		if (!('renderMix' in engine) || typeof engine.renderMix !== 'function') throw new Error('Clip rendering requires an offline audio engine.');
		engine.loadProject(preview, resources.sourceBuffers, { chunkSources: resources.sourceChunkProviders });
		const renderEngine = engine as typeof engine & Pick<EnginePublicApi, 'renderMix'>;
		const output = await renderEngine.renderMix({ ...clipRenderRange(clip.durationFrames), signal });
		signal.throwIfAborted();
		if ('getChannelData' in output) return output;
		return asAudioBuffer(audioBufferChannels(output), project.sampleRate);
	} finally { await engine.dispose(); }
}

function clipRenderPreview(project: ClipTransformProject, clip: ClipTransformClip, source: ClipTransformSource) {
	const channelCount = Number(source.channelCount);
	const rateChangesPitch = clip.linkPitchAndTempo === true || clip.warpMap != null;
	return { ...createAudioPreviewProject({ sampleRate: project.sampleRate, masterChannels: channelCount,
		sources: [source], tracks: [{ id: 'linked-render', type: 'audio', name: 'Clip', channelCount, clipIds: [clip.id] }],
		clips: [{ ...clip, anchor: 'sample', musicalStartBeat: null, musicalDurationBeats: null, musicalExtent: 'fixedSamples',
			timelineStartFrame: 0, gain: 1, inverted: false, envelope: [], fadeInFrames: 0, fadeOutFrames: 0, effectsActive: false,
			groupId: null, avLinkId: null, binItemId: null, pitchCents: rateChangesPitch ? 0 : clip.pitchCents, linkPitchAndTempo: rateChangesPitch,
			warpMap: clipSourcePreviewWarpMap(project as unknown as ClipSourceTimingProject, clip,
				{ sampleRate: Number(source.sampleRate), frameCount: Number(source.frameCount) }),
		}],
	}), tempoMap: (project as unknown as ClipSourceTimingProject).tempoMap };
}

function clipRenderRange(duration: number) {
	return { startFrame: 0, endFrame: duration, includeTail: false, includeMaster: false,
		includeTrackPan: false, preRollFrames: 0 } as const;
}

async function renderProductPreview(render: ProductAudioMixRenderer, preview: ReturnType<typeof clipRenderPreview>,
	duration: number, signal: AbortSignal): Promise<AudioBufferLike | null> {
	const output = await render(preview, { ...clipRenderRange(duration), trackId: 'linked-render', respectMuteSolo: false, outputFrames: duration }, signal);
	signal.throwIfAborted();
	if (!output) return null;
	const buffer = new AudioBuffer({ length: output.frameCount, numberOfChannels: output.channels.length, sampleRate: output.sampleRate });
	output.channels.forEach((channel, index) => buffer.getChannelData(index).set(channel));
	return buffer;
}

function asAudioBuffer(channels: readonly Float32Array[], sampleRate: number): AudioBufferLike {
	return { length: channels[0]!.length, numberOfChannels: channels.length, sampleRate, getChannelData: channel => channels[channel]! };
}
