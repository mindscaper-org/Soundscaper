/* SPDX-License-Identifier: AGPL-3.0-only */

import { resolveRuntimeTrackProjection } from '../common/editor/runtime-clip-projection.ts';
import { resolveRuntimeTimelineAnnotationsInDocumentOrder } from '../common/editor/runtime-timeline-annotation-projection.ts';
import type { TimelineAnnotationColor } from '../common/editor/timeline-annotation.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { colour, element } from './tracktion-legacy-edit-xml.ts';

interface Marker {
	readonly name: string;
	readonly color?: string;
	readonly start: number;
	readonly end: number;
}

const annotationColours: Readonly<Record<TimelineAnnotationColor, string>> = {
	auto: '', blue: '#66a3ff', violet: '#9996fc', magenta: '#da8ccc', teal: '#34b494', cyan: '#48becf',
	green: '#74be59', orange: '#ff9e65', red: '#f08080', yellow: '#e8c050',
};

export function legacyTracktionMarkers(project: SoundscaperProject, playbackRate: number, nextId: () => number): string {
	const annotations = project.timelineAnnotations.length ? resolveRuntimeTimelineAnnotationsInDocumentOrder(project) : [];
	const markers: Marker[] = annotations
		.filter(({ sequenceId }) => sequenceId === project.primarySequenceId)
		.map(({ name, color, timelineStartFrame, timelineEndFrame }) => ({
			name, color: annotationColours[color], start: timelineStartFrame, end: timelineEndFrame,
		}));
	for (const track of project.tracks) {
		if (track.type !== 'label') continue;
		for (const label of resolveRuntimeTrackProjection(project, track).labels) {
			const start = label.startFrame ?? 0;
			markers.push({ name: label.title ?? '', color: label.color ?? track.color ?? '', start, end: label.endFrame ?? start });
		}
	}
	if (!markers.length) return '';
	const frameRate = project.sampleRate * playbackRate;
	const id = nextId();
	return element('MARKERTRACK', { id }, markers.map(({ name, color, start, end }, index) =>
		element('MARKERCLIP', { id: nextId(), markerID: index + 1, name, start: start / frameRate,
			length: (end - start) / frameRate, offset: 0, sync: 1, ...colour(color ?? '') })).join('\n'));
}
