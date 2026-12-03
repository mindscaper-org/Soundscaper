/* SPDX-License-Identifier: AGPL-3.0-only */

import { readClipLoop } from '../../audio-clip-loop.ts';
import { clipSourceDisplayRange, clipSourceFrameToDisplay, type ClipSourceTimingClip, type ClipSourceTimingProject, type ClipSourceTimingSource } from '../../clip-source-timing.ts';
import { MAX_REX_SLICES } from '../../rex/rex-container.ts';
import { REX_LOOP_EXTENSION } from '../../rex/rex-loop-metadata.ts';
import { firstLoopDisplayFrame } from './clip-source-selection.ts';

interface Guide {
	readonly sourceFrame: number;
	readonly displayFrame: number;
	readonly number: number;
}

/** Project source-relative slices onto the active clip body in the Source Monitor. */
export function projectRexSliceGuides(project: ClipSourceTimingProject, clip: ClipSourceTimingClip,
	source: ClipSourceTimingSource & { readonly opaqueExtensions?: unknown },
	window: { readonly startFrame: number; readonly endFrame: number; readonly width: number },
): readonly Guide[] {
	const extensions = objectRecord(source.opaqueExtensions);
	const offsets = objectRecord(extensions?.[REX_LOOP_EXTENSION])?.sliceFrames;
	if (!Array.isArray(offsets) || !offsets.length || offsets.length > MAX_REX_SLICES) return [];
	const visible = clipSourceDisplayRange(clip, source, project.sampleRate);
	const from = Math.max(window.startFrame, visible.startFrame);
	const to = Math.min(window.endFrame, visible.endFrame);
	if (!(to > from) || !(window.width > 0)) return [];
	const columnCount = Math.min(256, Math.ceil(window.width));
	const framesPerColumn = (window.endFrame - window.startFrame) / columnCount;
	const sourceEnd = clip.sourceStartFrame + clip.sourceDurationFrames;
	const loop = readClipLoop(clip);
	const columns = new Map<number, Guide>();
	for (const [index, frame] of offsets.entries()) {
		if (typeof frame !== 'number' || !Number.isSafeInteger(frame) || frame < clip.sourceStartFrame || frame >= sourceEnd) continue;
		if (loop) {
			const phase = firstLoopDisplayFrame(clip, loop, visible.startFrame, frame);
			const period = loop.periodFrames;
			const first = phase + Math.max(0, Math.ceil((from - phase) / period)) * period;
			const stride = period * Math.max(1, Math.ceil(framesPerColumn / period));
			for (let display = first; display <= to; display += stride) putGuide(frame, display, index + 1);
		} else {
			putGuide(frame, clipSourceFrameToDisplay(project, clip, source, frame), index + 1);
		}
	}
	return [...columns.values()].sort((a, b) => a.displayFrame - b.displayFrame);

	function putGuide(sourceFrame: number, displayFrame: number, number: number): void {
		const isReversedEnd = clip.reversed && sourceFrame === clip.sourceStartFrame && displayFrame === visible.endFrame;
		if (displayFrame < from || displayFrame > to || displayFrame === to && !isReversedEnd) return;
		const column = Math.min(columnCount - 1, Math.floor((displayFrame - window.startFrame) / framesPerColumn));
		const previous = columns.get(column);
		if (!previous || displayFrame < previous.displayFrame) columns.set(column, { sourceFrame, displayFrame, number });
	}
}

function objectRecord(value: unknown): Readonly<Record<string, unknown>> | null {
	return value && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : null;
}
