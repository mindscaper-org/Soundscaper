/* SPDX-License-Identifier: AGPL-3.0-only */
import { readClipLoop, type ClipLoop } from './audio-clip-loop.ts';

export interface UnwarpedClipSourceProjection {
	readonly durationFrames: number;
	readonly sourceStartFrame: number;
	readonly sourceDurationFrames: number;
	readonly reversed: boolean;
	readonly opaqueExtensions?: unknown;
}

export interface ProjectedClipSourceRange {
	readonly startFrame: number;
	readonly endFrame: number;
}

/**
 * Project clip-local timeline boundaries into an ordered source range.
 * Callers retain ownership of admission, clamping and rounding policy.
 */
export function projectUnwarpedClipSourceRange(
	clip: UnwarpedClipSourceProjection,
	localStartFrame: number,
	localEndFrame: number,
): ProjectedClipSourceRange {
	return projectSourceRange(clip, localStartFrame, localEndFrame, readClipLoop(clip));
}

/** Prepare one geometry for all column ranges in a synchronous waveform projection. */
export function createUnwarpedClipSourceRangeProjector(
	clip: UnwarpedClipSourceProjection,
): (localStartFrame: number, localEndFrame: number) => ProjectedClipSourceRange {
	const loop = readClipLoop(clip);
	const ratio = clip.sourceDurationFrames / (loop?.periodFrames ?? clip.durationFrames);
	return (start, end) => projectSourceRange(clip, start, end, loop, ratio);
}

function projectSourceRange(
	clip: UnwarpedClipSourceProjection,
	localStartFrame: number,
	localEndFrame: number,
	loop: ClipLoop | null,
	preparedRatio?: number,
): ProjectedClipSourceRange {
	if (loop) {
		const offset = (localStartFrame + loop.offsetFrames) % loop.periodFrames;
		const span = localEndFrame - localStartFrame;
		if (offset + span > loop.periodFrames) return { startFrame: clip.sourceStartFrame, endFrame: clip.sourceStartFrame + clip.sourceDurationFrames };
		localStartFrame = offset;
		localEndFrame = offset + span;
	}
	const sourceFramesPerTimelineFrame = preparedRatio ?? clip.sourceDurationFrames / (loop?.periodFrames ?? clip.durationFrames);
	const relativeStartFrame = localStartFrame * sourceFramesPerTimelineFrame;
	const relativeEndFrame = localEndFrame * sourceFramesPerTimelineFrame;
	const projectedStartFrame = clip.sourceStartFrame + (clip.reversed
		? clip.sourceDurationFrames - relativeStartFrame
		: relativeStartFrame);
	const projectedEndFrame = clip.sourceStartFrame + (clip.reversed
		? clip.sourceDurationFrames - relativeEndFrame
		: relativeEndFrame);
	return {
		startFrame: Math.min(projectedStartFrame, projectedEndFrame),
		endFrame: Math.max(projectedStartFrame, projectedEndFrame),
	};
}
