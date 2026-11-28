/* SPDX-License-Identifier: AGPL-3.0-only */

import { projectForCommand } from '../common/editor/command-project-view.ts';
import type { EditorProjectRuntimeProfile } from '../common/editor/project-runtime-profile.ts';
import type { RuntimeClipProject } from '../common/editor/runtime-clip-projection.ts';
import {
	framescaperProjectFeatureRequirementsForV17Foundation,
} from './editor-project-feature-requirements-sequence.ts';
import {
	materializeFramescaperNestedPlaybackFoundationSequence,
} from './editor-project-sequence-nested-playback.ts';
import {
	materializeFramescaperMulticameraPlaybackProjectSequence,
} from './editor-project-sequence-multicam-playback.ts';
import { assertFramescaperProjectSequenceProfile } from './editor-domain-runtime-profile.ts';
import {
	validateFramescaperProjectSequence,
	type FramescaperProjectSequence,
} from './editor-project-sequence.ts';

export interface FramescaperProjectRuntimeFoundationV17 extends RuntimeClipProject {
	readonly id: string;
	readonly schemaVersion: 17;
	readonly sources: readonly Readonly<Record<string, unknown>>[];
}

/**
 * Produce the exact V17-shaped transient document accepted by the unchanged
 * playback engine. Private sequence attachment authority and its requirement never
 * cross this boundary; canonical source identities still address originals.
 */
export function framescaperProjectForPlaybackFoundationSequence(
	profile: EditorProjectRuntimeProfile | unknown,
	project: FramescaperProjectSequence | unknown,
): FramescaperProjectRuntimeFoundationV17 {
	const playback = activeAngleProject(profile, project);
	if (playback.subsequences.length > 0) {
		return materializeFramescaperNestedPlaybackFoundationSequence(profile, playback);
	}
	return v17Foundation(profile, playback);
}

/**
 * Produce the same V17-shaped transient without the nested flattening. Command,
 * timeline, and preview consumers address authored clips, tracks, and selection
 * by their persisted identity, so only the identity-preserving active-angle
 * substitution may cross this boundary.
 */
export function framescaperProjectForAuthoredFoundationSequence(
	profile: EditorProjectRuntimeProfile | unknown,
	project: FramescaperProjectSequence | unknown,
): FramescaperProjectRuntimeFoundationV17 {
	return v17Foundation(profile, activeAngleProject(profile, project));
}

function activeAngleProject(
	profile: EditorProjectRuntimeProfile | unknown,
	project: FramescaperProjectSequence | unknown,
): FramescaperProjectSequence {
	assertFramescaperProjectSequenceProfile(profile);
	validateFramescaperProjectSequence(profile, project);
	const canonical = project as FramescaperProjectSequence;
	return canonical.multicameraGroups.length > 0
		? materializeFramescaperMulticameraPlaybackProjectSequence(profile, canonical)
		: canonical;
}

function v17Foundation(
	profile: EditorProjectRuntimeProfile | unknown,
	playback: FramescaperProjectSequence,
): FramescaperProjectRuntimeFoundationV17 {
	const sources = playback.sources.map((source) => {
		const foundationSource: Record<string, unknown> = { ...source };
		delete foundationSource.proxyAttachment;
		return Object.freeze(foundationSource);
	});
	const foundation: Record<string, unknown> = {
		...playback,
		schemaVersion: 17,
		sources: Object.freeze(sources),
		featureRequirements: framescaperProjectFeatureRequirementsForV17Foundation(
			profile,
			playback,
		),
	};
	delete foundation.schemaFamily;
	delete foundation.subsequences;
	delete foundation.multicameraGroups;
	return Object.freeze(foundation) as FramescaperProjectRuntimeFoundationV17;
}

/** Produce the branded command projection without teaching global V17 helpers about sequence. */
export function framescaperProjectForCommandConsumersSequence(
	profile: EditorProjectRuntimeProfile | unknown,
	project: FramescaperProjectSequence | unknown,
): FramescaperProjectRuntimeFoundationV17 {
	assertFramescaperProjectSequenceProfile(profile);
	validateFramescaperProjectSequence(profile, project);
	const { schemaFamily: _schemaFamily, ...body } = project as FramescaperProjectSequence;
	return projectForCommand({ ...body, schemaVersion: 17 as const });
}
