/* SPDX-License-Identifier: AGPL-3.0-only */

import { roundRational, scaleSampleFrame } from '../../../timeline-time.ts';
import type { RecordingSelection } from '../recording-transaction-types.ts';

interface RecordingPlacement {
	readonly startFrame: number;
	readonly sourceOffsetFrames: number;
	readonly sampleRate: number;
	readonly transportRate?: number;
	readonly selection: RecordingSelection | null;
}

type RecordingFrameRounding = 'point' | 'enclosingEnd';
type FrameScaler = (frames: number, inputRate: number, outputRate: number) => number;

export function projectDurationToCaptureFrames(
	frames: number,
	projectRate: number,
	captureRate: number,
	transportRate: number,
	policy: RecordingFrameRounding = 'point',
): number {
	if (transportRate === 1) {
		return scaleSampleFrame(frames, projectRate, captureRate, policy === 'enclosingEnd' ? 'enclosingEnd' : 'point');
	}
	const ratio = recordingClockRatio(projectRate, captureRate, transportRate);
	return roundRational(BigInt(frames) * ratio.capture, ratio.project, policy === 'enclosingEnd' ? 'enclosingEnd' : 'point');
}

function recordingClockRatio(projectRate: number, captureRate: number, transportRate: number) {
	// Playback rates between 0.01 and 3 have a plain decimal representation.
	const [whole, fraction = ''] = String(transportRate).split('.');
	return { project: BigInt(projectRate) * BigInt(`${whole}${fraction}`),
		capture: BigInt(captureRate) * 10n ** BigInt(fraction.length) };
}

/** Map absolute checkpoint offsets before rounding so adjacent segments share one boundary. */
export function recordingSegmentPlacement(
	placement: RecordingPlacement,
	segment: Readonly<{ frameStart: number; frameCount: number }>,
	projectRate: number,
	scale: FrameScaler = scaleSampleFrame,
) {
	const { sourceOffsetFrames, selection, transportRate = 1, sampleRate } = placement;
	const visibleStart = Math.max(segment.frameStart, sourceOffsetFrames);
	const sourceEnd = segment.frameStart + segment.frameCount;
	if (sourceEnd <= visibleStart) return null;
	const ratio = transportRate === 1 ? null : recordingClockRatio(projectRate, sampleRate, transportRate);
	const projectOffset = (frames: number) => ratio
		? roundRational(BigInt(frames) * ratio.project, ratio.capture, 'point')
		: scale(frames, sampleRate, projectRate);
	const startFrame = placement.startFrame + projectOffset(visibleStart - sourceOffsetFrames);
	const capturedEndFrame = placement.startFrame + projectOffset(sourceEnd - sourceOffsetFrames);
	const endFrame = selection
		? Math.min(capturedEndFrame, placement.startFrame + selection.endFrame - selection.startFrame)
		: capturedEndFrame;
	if (endFrame <= startFrame) return null;
	const sourceStartFrame = visibleStart - segment.frameStart;
	const availableFrames = sourceEnd - visibleStart;
	const sourceDurationFrames = selection && (transportRate === 1 || endFrame < capturedEndFrame)
		? Math.min(availableFrames, Math.max(1, transportRate === 1
			? scale(endFrame - startFrame, projectRate, sampleRate)
			: projectDurationToCaptureFrames(endFrame - placement.startFrame, projectRate, sampleRate, transportRate)
				+ sourceOffsetFrames - visibleStart))
		: availableFrames;
	return { startFrame, endFrame, sourceStartFrame, sourceDurationFrames,
		...(transportRate === 1 ? {} : { tapeSpeedRatio: 1 / transportRate }) };
}
