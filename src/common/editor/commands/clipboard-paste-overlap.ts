/* SPDX-License-Identifier: AGPL-3.0-only */

import { clipsOverlap } from '../project.js';

interface PasteClipRange {
	readonly timelineStartFrame: number;
	readonly durationFrames: number;
}

/** Use the largest ending boundary among clips that begin before the new clip ends. */
export function existingPasteOverlap(clips: readonly PasteClipRange[], expectedAdditions: number) {
	const scan = (clip: PasteClipRange) => clips.some(candidate => clipsOverlap(candidate, clip));
	if (clips.length < 32 || expectedAdditions < 8) return scan;
	const ranges: { start: number; end: number }[] = [];
	let ordered = true;
	let previousStart = -Infinity;
	for (const clip of clips) {
		const start = clip.timelineStartFrame;
		const end = start + clip.durationFrames;
		if (!Number.isFinite(start) || !Number.isFinite(end)) return scan;
		ordered &&= start >= previousStart;
		previousStart = start;
		ranges.push({ start, end });
	}
	if (!ordered) ranges.sort((left, right) => left.start - right.start);
	let maximumEnd = -Infinity;
	for (const range of ranges) {
		maximumEnd = Math.max(maximumEnd, range.end);
		range.end = maximumEnd;
	}
	return (clip: PasteClipRange) => {
		const start = clip.timelineStartFrame;
		const end = start + clip.durationFrames;
		let low = 0;
		let high = ranges.length;
		while (low < high) {
			const middle = (low + high) >>> 1;
			if (ranges[middle]!.start < end) low = middle + 1;
			else high = middle;
		}
		return low > 0 && ranges[low - 1]!.end > start;
	};
}

/** Ordered or reverse-ordered additions usually extend the pending span. */
export function pendingPasteAdmission() {
	const pending: PasteClipRange[] = [];
	let earliestStart = Infinity;
	let latestEnd = -Infinity;
	return (clip: PasteClipRange) => {
		const start = clip.timelineStartFrame;
		const end = start + clip.durationFrames;
		if (start < latestEnd && end > earliestStart && pending.some(candidate => clipsOverlap(candidate, clip))) return false;
		pending.push(clip);
		earliestStart = Math.min(earliestStart, start);
		latestEnd = Math.max(latestEnd, end);
		return true;
	};
}
