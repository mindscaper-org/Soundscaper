/* SPDX-License-Identifier: AGPL-3.0-only */

import type { TracktionTrackView } from '../tracktion-project-contract.ts';

const optionText = (name: string): string => name.replace(/[\t\n\f\r ]+/gu, ' ').trim();

export function labelTracktionTrackChoices(tracks: readonly TracktionTrackView[], trackLabel: string): readonly TracktionTrackView[] {
	const usedLabels = new Set<string>();
	const repeatedLabels = new Set<string>();
	for (const track of tracks) {
		const name = optionText(track.name);
		if (usedLabels.has(name)) repeatedLabels.add(name);
		usedLabels.add(name);
	}
	if (!repeatedLabels.size) return tracks;
	return tracks.map((track, index) => {
		const name = optionText(track.name);
		if (!repeatedLabels.has(name)) return track;
		const base = optionText(`${name} (${trackLabel} ${index + 1})`);
		let label = base;
		for (let suffix = 2; usedLabels.has(label); suffix += 1) label = `${base} (${suffix})`;
		usedLabels.add(label);
		return { ...track, name: label };
	});
}
