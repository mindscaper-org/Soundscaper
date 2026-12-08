/* SPDX-License-Identifier: AGPL-3.0-only */

interface CaptionInterval {
	readonly startSeconds: number;
	readonly endSeconds: number;
	readonly height: number;
}

/** Index interval boundaries once, keeping the original stack order across sequential frames and seeks. */
export function createCaptionTimeline<Cue extends CaptionInterval>(cues: readonly Cue[]) {
	const boundaries = cues.flatMap(({ startSeconds, endSeconds, height }, index) => endSeconds > startSeconds ? [
		{ seconds: startSeconds, index, starts: true, heightChange: height },
		{ seconds: endSeconds, index, starts: false, heightChange: -height },
	] : []).sort((left, right) => left.seconds - right.seconds || Number(left.starts) - Number(right.starts));
	let height = 0;
	let maximumHeight = 0;
	for (const { heightChange } of boundaries) {
		height += heightChange;
		maximumHeight = Math.max(maximumHeight, height);
	}

	const empty: readonly Cue[] = [];
	const active = new Set<number>();
	let cursor = 0;
	let visible = empty;
	return { maximumHeight, at };

	function at(seconds: number): readonly Cue[] {
		if (Number.isNaN(seconds)) return empty;
		const previous = cursor;
		while (cursor < boundaries.length && boundaries[cursor]!.seconds <= seconds) {
			const { index, starts } = boundaries[cursor++]!;
			if (starts) active.add(index);
			else active.delete(index);
		}
		while (cursor > 0 && boundaries[cursor - 1]!.seconds > seconds) {
			const { index, starts } = boundaries[--cursor]!;
			if (starts) active.delete(index);
			else active.add(index);
		}
		if (cursor !== previous) visible = active.size === 0 ? empty
			: [...active].sort((left, right) => left - right).map(index => cues[index]!);
		return visible;
	}
}
