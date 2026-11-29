/* SPDX-License-Identifier: AGPL-3.0-only */

import type { ClipCrossfadeRanges } from '../common/editor/audio-clip-overlap.ts';
import type { AudioClipLeaf } from '../common/editor/project-media-types.ts';
import { element } from './tracktion-legacy-edit-xml.ts';

export function legacyTracktionClipEnvelope(points: AudioClipLeaf['envelope'], durationFrames: number,
	framesPerSecond: number, sourceOffset: number, multiplier = 1): string | undefined {
	if (!points.length && multiplier === 1) return undefined;
	const point = (frame: number, value: number) => element('POINT', { time: frame / framesPerSecond, value, linear: true });
	const children = points[0] && points[0].frame > 0 ? [point(0, 1)] : [];
	for (const { frame, value } of points) {
		children.push(point(Math.min(frame, durationFrames), value));
		if (frame >= durationFrames) break;
	}
	return element('SOUNDSCAPERCLIPGAIN', { sourceOffset, ...(multiplier !== 1 && { multiplier }) },
		children.length ? children.join('\n') : undefined);
}

export function legacyTracktionFades(clip: AudioClipLeaf, crossfades: ClipCrossfadeRanges | undefined,
	durationFrames: number, framesPerSecond: number, sourceOffset: number) {
	const duration = durationFrames / framesPerSecond;
	// Proper overlaps meet the incoming clip's start and outgoing clip's end.
	// The shared resolver merges all windows on each edge.
	const incoming = crossfades?.crossfadeInRanges[0];
	const outgoing = crossfades?.crossfadeOutRanges[0];
	const fadeIn = (incoming?.[1] ?? Math.min(clip.fadeInFrames, durationFrames)) / framesPerSecond;
	const fadeOut = (outgoing ? durationFrames - outgoing[0] : Math.min(clip.fadeOutFrames, durationFrames)) / framesPerSecond;
	const inShape = clip.fadeInShape ?? (incoming ? 1 : undefined);
	const outShape = clip.fadeOutShape ?? (outgoing ? 1 : undefined);
	const inExponent = inShape ?? 1;
	const outExponent = outShape ?? 1;
	const overlappingEdges = fadeIn + fadeOut > duration;
	// Tracktion scales intersecting fades when loading clip attributes. Retain
	// the original windows in its graph so it can multiply both full curves.
	const inWindow = fadeIn > 0 && (overlappingEdges || inExponent !== 1);
	const outWindow = fadeOut > 0 && (overlappingEdges || outExponent !== 1);
	const windows = inWindow || outWindow ? element('SOUNDSCAPERFADEWINDOWS', {
		...(inWindow && { inFrom: sourceOffset, inTo: sourceOffset + fadeIn, inExponent }),
		...(outWindow && { outFrom: sourceOffset + duration - fadeOut, outTo: sourceOffset + duration, outExponent }),
	}) : undefined;
	return { fadeIn, fadeOut, fadeInType: inShape === undefined ? 1 : 2, fadeOutType: outShape === undefined ? 1 : 2, windows };
}
