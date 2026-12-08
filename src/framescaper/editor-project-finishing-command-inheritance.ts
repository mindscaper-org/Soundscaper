/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	reconcileFramescaperProjectFeatureRequirementsFinishing,
	FRAMESCAPER_FINISHING_STATE_FIELDS,
	restoreFramescaperProjectFinishingEnvelopes,
} from './editor-project-feature-requirements-finishing.ts';
import {
	applyFramescaperProjectCommandVisual,
	type FramescaperProjectCommandOptionsVisual,
} from './editor-project-visual-commands.ts';
import { FRAMESCAPER_VISUAL_PROJECT_CANDIDATE_PROFILE } from './editor-domain-runtime-profile.ts';
import {
	framescaperProjectVisualFoundationFinishing,
	normalizeFramescaperProjectFinishingStateFinishing,
	validateFramescaperProjectFinishing,
	type FramescaperProjectFinishing,
} from './editor-project-finishing-validation.ts';
import { reconcileInheritedFramescaperProjectStateFinishing } from './editor-project-finishing-inherited-state.ts';
import { assertJoinedCameraFinishing } from './editor-join-finishing-admission.ts';
import { isFramescaperSequenceCommandSequence } from './editor-project-sequence-sequence.ts';

/** Apply one maintained visual command without allowing it to observe or erase finishing state. */
export function applyInheritedFramescaperProjectCommandFinishing(
	profile: unknown,
	project: FramescaperProjectFinishing,
	command: unknown,
	options: FramescaperProjectCommandOptionsVisual,
): FramescaperProjectFinishing {
	validateFramescaperProjectFinishing(profile, project);
	assertJoinedCameraFinishing(project, command);
	if (isFramescaperSequenceCommandSequence(command) && command.type === 'sequence/delete'
		&& project.videoCaptionTracks.some(({ sequenceId }) => sequenceId === command.sequenceId)) {
		throw new RangeError(`Sequence ${command.sequenceId} contains caption tracks and cannot be deleted.`);
	}
	const foundation = framescaperProjectVisualFoundationFinishing(profile, project);
	const finishing = project as unknown as Readonly<Record<string, unknown>>;
	// Compatible inherited strip commands must start from the accepted curves.
	restoreFramescaperProjectFinishingEnvelopes(foundation, finishing);
	const applied = applyFramescaperProjectCommandVisual(
		FRAMESCAPER_VISUAL_PROJECT_CANDIDATE_PROFILE,
		foundation,
		command,
		options,
	) as unknown as Record<string, unknown>;
	applied.schemaVersion =  1;
	for (const field of FRAMESCAPER_FINISHING_STATE_FIELDS) {
		applied[field] = structuredClone(finishing[field]);
	}
	reconcileInheritedFramescaperProjectStateFinishing(applied);
	normalizeFramescaperProjectFinishingStateFinishing(applied);
	applied.featureRequirements = reconcileFramescaperProjectFeatureRequirementsFinishing(profile, applied);
	validateFramescaperProjectFinishing(profile, applied);
	return applied as unknown as FramescaperProjectFinishing;
}
