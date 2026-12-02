/* SPDX-License-Identifier: AGPL-3.0-only */

import { createClipEditIndex, requireIndexedTrack } from './clip-edit-index.ts';
import { firstById } from './editing-work-index.ts';
import { requireClip, requireTrack } from './shared-runtime.js';

interface Identified { readonly id: string }
interface SelectionInventory {
	readonly tracks: readonly Identified[];
	readonly clips: Identified[];
}

/** Preserve first missing ID diagnostics while indexing the larger selections. */
export function assertSelectionInventory(project: SelectionInventory, trackIds: readonly string[], clipIds: readonly string[]): void {
	if (trackIds.length > 4) {
		const trackById = firstById(project.tracks);
		for (const trackId of trackIds) requireIndexedTrack(trackById, trackId);
	} else {
		for (const trackId of trackIds) requireTrack(project, trackId);
	}
	if (clipIds.length > 4) {
		const clipIndex = createClipEditIndex(project.clips, clipIds);
		for (const clipId of clipIds) clipIndex.require(clipId);
	} else {
		for (const clipId of clipIds) requireClip(project, clipId);
	}
}
