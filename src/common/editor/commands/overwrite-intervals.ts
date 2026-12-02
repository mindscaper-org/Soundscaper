/* SPDX-License-Identifier: AGPL-3.0-only */

export type OverwriteInterval = [startFrame: number, endFrame: number];

/** Record each distinct interval once per track, including intervals propagated to that track. */
export function createOverwriteCutCatalog() {
	const byTrack = new Map<string, Map<string, OverwriteInterval>>();
	const pending: { trackId: string; cut: OverwriteInterval }[] = [];
	return {
		pending,
		append(trackId: string, cut: OverwriteInterval): void {
			let trackCuts = byTrack.get(trackId);
			if (!trackCuts) {
				trackCuts = new Map();
				byTrack.set(trackId, trackCuts);
			}
			const key = `${String(cut[0])}:${String(cut[1])}`;
			if (trackCuts.has(key)) return;
			trackCuts.set(key, cut);
			pending.push({ trackId, cut });
		},
		prepare(trackId: string): OverwriteInterval[] | null {
			const cuts = byTrack.get(trackId);
			return cuts ? mergeOverwriteCuts([...cuts.values()]) : null;
		},
	};
}

/** Sort a private list of cuts once, then coalesce its overlapping and touching spans. */
export function mergeOverwriteCuts(cuts: OverwriteInterval[]): OverwriteInterval[] {
	cuts.sort((left, right) => left[0] - right[0]);
	const merged: OverwriteInterval[] = [];
	for (const cut of cuts) {
		const previous = merged.at(-1);
		if (!previous || previous[1] < cut[0]) merged.push(cut);
		else if (previous[1] < cut[1]) merged[merged.length - 1] = [previous[0], cut[1]];
	}
	return merged;
}

/** Walk only cuts meeting this clip, emitting each surviving gap once. */
export function remainingRangesAfterCuts(
	startFrame: number, endFrame: number, cuts: readonly OverwriteInterval[],
): OverwriteInterval[] | null {
	let low = 0;
	let high = cuts.length;
	while (low < high) {
		const middle = (low + high) >>> 1;
		if (cuts[middle]![1] <= startFrame) low = middle + 1;
		else high = middle;
	}
	const firstCut = cuts[low];
	if (!firstCut || firstCut[0] >= endFrame) return null;
	const ranges: OverwriteInterval[] = [];
	let cursor = startFrame;
	for (let index = low; index < cuts.length; index += 1) {
		const [cutStart, cutEnd] = cuts[index]!;
		if (cutStart >= endFrame) break;
		if (cursor < cutStart) ranges.push([cursor, cutStart]);
		if (cutEnd >= endFrame) return ranges;
		cursor = cutEnd;
	}
	ranges.push([cursor, endFrame]);
	return ranges;
}
