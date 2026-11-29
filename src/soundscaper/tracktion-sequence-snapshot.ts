/* SPDX-License-Identifier: AGPL-3.0-only */

import { reconcileProjectOwnedFeatureRequirements } from '../common/editor/project-owned-feature-requirements.ts';
import { isSoundscaperProductionProject } from '../common/editor/project-schema-version.ts';
import { collectProjectSourceIds } from '../common/editor/retention.js';
import type { SoundscaperProject } from './editor-project-validation.ts';

/** A delivery has already filtered the mixer and timeline to one owning sequence. */
export function canonicalTracktionSequenceScope(input: unknown): unknown {
	if (!isSoundscaperProductionProject(input)) return input;
	const project = input as SoundscaperProject;
	if (project.sequences.length < 2) return project;
	const sequence = project.sequences.find(({ id }) => id === project.primarySequenceId);
	if (!sequence) return project;
	const trackIds = new Set(project.tracks.map(({ id }) => id));
	if (sequence.trackIds.length !== trackIds.size || !sequence.trackIds.every(id => trackIds.has(id))) return project;
	if (!project.sequences.some(({ id, trackIds }) => id !== sequence.id && trackIds.length)) return project;
	const folderIds = new Set(sequence.trackNodes.filter(({ kind }) => kind === 'folder').map(({ id }) => id));
	const clipIds = new Set(project.clips.map(({ id }) => id));
	const timelineAnnotations = project.timelineAnnotations.filter(({ sequenceId }) => sequenceId === sequence.id);
	const annotationIds = new Set(timelineAnnotations.map(({ id }) => id));
	const staged: SoundscaperProject = {
		...project,
		sequences: [sequence],
		trackFolders: project.trackFolders.filter(({ id }) => folderIds.has(id)),
		masteringSequences: project.masteringSequences.filter(({ sequenceId }) => sequenceId === sequence.id),
		timelineAnnotations,
		selection: { ...project.selection,
			...(project.selection.trackIds && { trackIds: project.selection.trackIds.filter(id => trackIds.has(id)) }),
			...(project.selection.clipIds && { clipIds: project.selection.clipIds.filter(id => clipIds.has(id)) }),
			annotationIds: project.selection.annotationIds.filter(id => annotationIds.has(id)),
		},
		view: { ...project.view, selectedTrackIds: project.view.selectedTrackIds.filter(id => trackIds.has(id)) },
	};
	const sourceIds = collectProjectSourceIds(staged) as Set<string>;
	const snapshot = { ...staged, sources: staged.sources.filter(({ id }) => sourceIds.has(id)) };
	return { ...snapshot, featureRequirements: reconcileProjectOwnedFeatureRequirements(snapshot, snapshot.featureRequirements) };
}
