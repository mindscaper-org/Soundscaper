/* SPDX-License-Identifier: AGPL-3.0-only */

import { buildAudioWarpRuntimeSegments, type AudioWarpRuntimeProject, type AudioWarpRuntimeClip } from '../common/editor/audio-warp-runtime.ts';
import { element } from './tracktion-legacy-edit-xml.ts';

/** Preserve the editor's rate-changing warp and its exact marker projection. */
export function legacyTracktionWarp(project: AudioWarpRuntimeProject, clip: AudioWarpRuntimeClip,
	sourceSampleRate: number, playbackRate: number): string {
	const { timelineStartFrame, durationFrames } = clip;
	const stop = timelineStartFrame + durationFrames;
	const segments = buildAudioWarpRuntimeSegments(project, clip, { startFrame: timelineStartFrame, endFrame: stop, sourceSampleRate });
	const framesPerSecond = project.sampleRate * playbackRate;
	const point = (frame: number, source: { num: number; den: number }) => warpPoint((frame - timelineStartFrame) / framesPerSecond, source.num / source.den);
	const points = segments.map(segment => point(segment.timelineStartFrame, segment.sourceStartFrame));
	points.push(point(stop, segments.at(-1)!.sourceEndFrame));
	return element('SOUNDSCAPERWARP', { bandLimited: 1 }, points.join('\n'));
}

export function legacyTracktionLinearRate(duration: number, startFrame: number, endFrame: number): string {
	return element('SOUNDSCAPERWARP', {}, `${warpPoint(0, startFrame)}\n${warpPoint(duration, endFrame)}`);
}

function warpPoint(time: number, sourceFrame: number): string {
	return element('POINT', { time, sourceFrame });
}
