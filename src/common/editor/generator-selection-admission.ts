/* SPDX-License-Identifier: AGPL-3.0-only */

import { clipContentRange, type ClipContentProject } from './clip-content-range.ts';
import type { EditingAuthoritySelection, EditingAuthorityTrack } from './commands/editing-selection-authority.ts';
import type { RuntimePersistedClip } from './runtime-clip-projection.ts';
import { resolveSelectionRange, type SelectionRange } from './selection-range.ts';

interface GeneratorProject extends ClipContentProject {
	readonly clips: readonly (RuntimePersistedClip & { readonly id: string })[];
	readonly tracks: readonly (EditingAuthorityTrack & { readonly locked?: unknown })[];
	readonly selection?: (EditingAuthoritySelection & { readonly frequencyRange?: unknown }) | null;
}

export function generatorSelectionRestriction(
	project: GeneratorProject | null | undefined, focusedTrackId: string | null | undefined,
	requestedTrackId?: string | null, selection: SelectionRange | null = resolveSelectionRange(project),
): 'generatorLockedDestination' | 'generatorContinuousSelection' | 'generatorSpectralSelection' | null {
	if (!project) return null;
	const selectedTrackIds = new Set(selection?.trackIds);
	const focused = project.tracks.find(track => track.type === 'audio' && track.id === (requestedTrackId || focusedTrackId));
	const selected = project.tracks.filter(track => track.type === 'audio' && selectedTrackIds.has(track.id));
	const fallback = focused ?? selected[0];
	const targets = selection && selected.length && !requestedTrackId ? selected : fallback ? [fallback] : [];
	if (targets.some(track => track.locked === true)) return 'generatorLockedDestination';
	if (!selection || !targets.length) return null;
	if (project.selection?.frequencyRange) return 'generatorSpectralSelection';
	if (selection.clipIds.length < 2) return null;

	const clips = new Map(project.clips.map(clip => [clip.id, clip]));
	const selectedClipIds = new Set(selection.clipIds);
	for (const track of targets) {
		const ranges = (track.clipIds ?? []).filter(id => selectedClipIds.has(id))
			.flatMap(id => {
				const clip = clips.get(id);
				const range = clip && clipContentRange(project, clip);
				return range ? [range] : [];
			}).sort((left, right) => left.startFrame - right.startFrame);
		let coveredUntil = selection.startFrame;
		for (const range of ranges) {
			if (range.startFrame > coveredUntil) break;
			coveredUntil = Math.max(coveredUntil, range.endFrame);
		}
		if (coveredUntil < selection.endFrame) return 'generatorContinuousSelection';
	}
	return null;
}
