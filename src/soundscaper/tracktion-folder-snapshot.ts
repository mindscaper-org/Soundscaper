/* SPDX-License-Identifier: AGPL-3.0-only */

import { reconcileProjectOwnedFeatureRequirements } from '../common/editor/project-owned-feature-requirements.ts';
import {
	inheritsTrackFolderMuteV12, isTrackFolderMediaStateProjectionV12, projectTrackFolderMediaStateV12,
	TRACK_FOLDER_STATE_PROJECTION_MARKER,
} from '../common/editor/track-folder-media-runtime.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';

type FolderMediaProject = SoundscaperProject & { readonly [TRACK_FOLDER_STATE_PROJECTION_MARKER]?: number };

/** Materialize the transient leaf gates in a serializable Tracktion snapshot. */
export function materializeTracktionFolderState(project: SoundscaperProject): SoundscaperProject {
	if (!isTrackFolderMediaStateProjectionV12(project) && !project.trackFolders.some(({ mute, solo }) => mute || solo)) return project;
	const media = projectTrackFolderMediaStateV12(project);
	const { [TRACK_FOLDER_STATE_PROJECTION_MARKER]: _projection, ...snapshot } = media as FolderMediaProject;
	const closed = new Set(media.tracks.filter(track =>
		track.type === 'audio' && track.mute && inheritsTrackFolderMuteV12(media, track.id)).map(({ id }) => id));
	const automationLanes = snapshot.automationLanes.filter(({ address }) => address.kind !== 'strip'
		|| address.parameterId !== 'mute' || address.strip.kind !== 'track' || !closed.has(address.strip.id));
	const staged = {
		...snapshot, automationLanes,
		// A stem may override an inherited gate on its programme lane while
		// retaining the original gates on its detector sources.
		trackFolders: snapshot.trackFolders.map(folder => folder.mute || folder.solo ? { ...folder, mute: false, solo: false } : folder),
	};
	return automationLanes.length === snapshot.automationLanes.length ? staged
		: { ...staged, featureRequirements: reconcileProjectOwnedFeatureRequirements(staged, staged.featureRequirements) };
}

export function unwrapTracktionFolderProjection(project: unknown): unknown {
	return isTrackFolderMediaStateProjectionV12(project) ? materializeTracktionFolderState(project as SoundscaperProject) : project;
}
