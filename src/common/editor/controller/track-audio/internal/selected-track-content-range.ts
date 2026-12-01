/* SPDX-License-Identifier: AGPL-3.0-only */

import { resolveRuntimeTrackProjection } from '../../../runtime-clip-projection.ts';
import { clipContentRange } from '../../../clip-content-range.ts';
import { takeCompTrackContentRanges } from '../../../take-comp-content-range.ts';
import { runtimeTimelineAnnotationContentRange } from '../../../runtime-timeline-annotation-projection.ts';
import type { SelectionViewProject } from './selection-view-service-types.d.ts';

export interface SelectedTrackContentRange {
	readonly startFrame: number;
	readonly endFrame: number;
}

/** A track region measures authored content, independently of the viewport tail. */
export function selectedTrackContentRange(
	project: SelectionViewProject,
	requestedTrackIds: readonly string[],
	emptyTrackDuration: () => number,
	options: Readonly<{ nativeAll?: boolean }> = {},
): SelectedTrackContentRange | null {
	const selectedIds = new Set(requestedTrackIds);
	const tracks = project.tracks.filter(track => selectedIds.has(track.id))
		.map(track => resolveRuntimeTrackProjection(project, track));
	const clipById = new Map(project.clips.map(clip => [clip.id, clip]));
	const takeRanges = takeCompTrackContentRanges(project, requestedTrackIds);
	let startFrame = Infinity;
	let endFrame = -Infinity;
	function include(start: number, end: number): void {
		startFrame = Math.min(startFrame, start);
		endFrame = Math.max(endFrame, end);
	}
	for (const range of takeRanges.values()) include(range.startFrame, range.endFrame);
	for (const track of tracks) {
		let hasContent = takeRanges.has(track.id);
		if (track.type === 'label') {
			for (const label of track.labels ?? []) {
				if (isFrame(label.startFrame) && isFrame(label.endFrame)) {
					include(label.startFrame, label.endFrame);
					hasContent = true;
				}
			}
		} else {
			for (const clipId of track.clipIds ?? []) {
				const clip = clipById.get(clipId);
				const range = clip ? clipContentRange(project, clip) : null;
				if (range) {
					include(range.startFrame, range.endFrame);
					hasContent = true;
				}
			}
		}
		if (options.nativeAll && !hasContent) include(0, 0);
	}
	const annotations = options.nativeAll ? runtimeTimelineAnnotationContentRange(project) : null;
	if (annotations) include(annotations.startFrame, annotations.endFrame);
	if (startFrame === Infinity) return tracks.length ? { startFrame: 0, endFrame: emptyTrackDuration() } : null;
	return { startFrame, endFrame };
}


function isFrame(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value);
}
