/* SPDX-License-Identifier: AGPL-3.0-only */

import { cloneProject } from '../../project.js';
import { exportSequenceProject } from '../../export-sequence-project.ts';
import { assertSequenceMixerDependencies } from '../../export-sequence-mixer.ts';
import type { ProjectFeatureAudioRenderedFallbackMetadata } from '../../project-feature-audio-rendered-fallback.ts';
import type { ProjectFeatureVideoRenderedFallbackMetadata } from '../../project-feature-video-rendered-fallback.ts';
import {
	inheritTrackFolderMediaStateProjectionV12,
	projectTrackFolderMediaStateV12,
} from '../../track-folder-media-runtime.ts';

/**
 * Detach the document an export renders from, without re-validating it.
 *
 * The delivery projection can carry trusted folder media state, verified
 * freeze renders, or a rendered fallback. It may also contain only the tracks
 * of the chosen delivery sequence while retaining the full hierarchy.
 *
 * The product validates the authored document on load and commit. Clone this
 * transient projection structurally and carry its folder-state trust forward.
 */
export function createExportRenderProject<Project extends object>(project: Project, replacementTrackIds: readonly string[] = []): Project {
	const mediaProject = projectTrackFolderMediaStateV12(project);
	const selected = exportSequenceProject(cloneProject(mediaProject as Parameters<typeof cloneProject>[0]) as Project, undefined, replacementTrackIds);
	const tracks = (selected as Readonly<{ tracks?: readonly Readonly<{ id: string }>[] }>).tracks ?? [];
	assertSequenceMixerDependencies(mediaProject, new Set(tracks.map(track => track.id)));
	return inheritTrackFolderMediaStateProjectionV12(
		mediaProject,
		selected,
	);
}

/** Validated delivery projections may replace native tracks with these private render owners. */
export function exportReplacementTrackIds(delivery: Readonly<{
	readonly audioRenderedFallback?: ProjectFeatureAudioRenderedFallbackMetadata | null;
	readonly videoRenderedFallback?: ProjectFeatureVideoRenderedFallbackMetadata | null;
}>): readonly string[] {
	const audio = delivery.audioRenderedFallback;
	const video = delivery.videoRenderedFallback;
	return Object.freeze([
		...(audio?.role === 'project-audio-mix-v1' ? [audio.trackId] : []),
		...(video?.role === 'project-video-render-v1' ? [video.trackId] : []),
	]);
}
