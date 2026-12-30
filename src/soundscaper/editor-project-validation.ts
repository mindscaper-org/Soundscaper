/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AutomationLaneV21 } from '../common/editor/automation-lane-v21.ts';
import { validateTrackPlaylists } from '../common/editor/track-playlists.ts';
import { prepareSoundscaperPlaylistValidation } from './editor-track-playlist-validation.ts';
import { validateSubprojectLinks } from '../common/editor/subprojects.ts';
import { validateSessionSnapshots } from '../common/editor/session-snapshots.ts';
import {
	normalizeAssistanceAssetReferencesV1,
	validateAssistanceAssetSourceBindingsV1,
	type AssistanceAssetReferenceV1,
} from '../common/editor/assistance/assistance-asset-reference-v1.ts';
import { readClosedDomainField } from '../common/foundation/closed-domain-value.ts';
import {
	MASTERING_SEQUENCE_LIMITS,
	createMasteringSequenceV23,
	type MasteringSequenceV23,
} from '../common/editor/mastering-sequence.ts';
import type { MixerGraphV21 } from '../common/editor/mixer-graph-v21.ts';
import type { ProjectDocumentBody } from '../common/editor/project-document-body-types.ts';
import {
	PROJECT_SCHEMA_VERSION,
	SOUNDSCAPER_PROJECT_SCHEMA_FAMILY,
	readProjectSchemaIdentity,
} from '../common/editor/project-schema-identity.ts';
import type { TakeCompDocumentGroup } from '../common/editor/take-comp-document-v17.ts';
import {
	normalizeSoundscaperNativePluginStates,
	type SoundscaperNativePluginState,
} from './editor-native-plugin-state.ts';
import {
	SOUNDSCAPER_PRODUCTION_PROJECT_FIELDS,
	validateSoundscaperProductionProject,
} from './editor-project-production-validation.ts';
import { validateSoundscaperProjectFeatureRequirements } from './editor-project-feature-requirements.ts';
import { isObjectValue } from '../common/foundation/object-value.ts';

export {
	PROJECT_SCHEMA_VERSION,
	SOUNDSCAPER_PROJECT_SCHEMA_FAMILY,
} from '../common/editor/project-schema-identity.ts';

export const SOUNDSCAPER_PROJECT_FIELDS = Object.freeze([
	'schemaFamily',
	...SOUNDSCAPER_PRODUCTION_PROJECT_FIELDS,
	'masteringSequences',
	'nativePluginStates',
	'assistanceAssets',
] as const);

export interface SoundscaperProject extends ProjectDocumentBody {
	readonly schemaFamily: typeof SOUNDSCAPER_PROJECT_SCHEMA_FAMILY;
	readonly schemaVersion: typeof PROJECT_SCHEMA_VERSION;
	readonly automationLanes: readonly AutomationLaneV21[];
	readonly mixer: MixerGraphV21;
	readonly takeGroups: readonly TakeCompDocumentGroup[];
	readonly masteringSequences: readonly MasteringSequenceV23[];
	readonly nativePluginStates: readonly Readonly<SoundscaperNativePluginState>[];
	readonly assistanceAssets: readonly Readonly<AssistanceAssetReferenceV1>[];
}

/** Validate the complete Soundscaper 1.0 project authority. */
export function validateSoundscaperProject(project: unknown): project is SoundscaperProject {
	const identity = readProjectSchemaIdentity(project);
	if (identity.schemaFamily !== SOUNDSCAPER_PROJECT_SCHEMA_FAMILY
		|| identity.schemaVersion !== PROJECT_SCHEMA_VERSION) {
		throw new RangeError('The exact Soundscaper project schema identity is required.');
	}
	validateSoundscaperProductionProject(project, {
		schemaVersion: PROJECT_SCHEMA_VERSION,
		label: 'Soundscaper project',
		projectFields: SOUNDSCAPER_PROJECT_FIELDS,
		validateAdditions,
		validateFeatureRequirements: validateSoundscaperProjectFeatureRequirements,
	});
	return true;
}

const admittedMasteringOrders = new WeakSet<readonly unknown[]>();

/** Normalize the persisted mastering collection and its stable wire. */
export function normalizeSoundscaperMasteringSequences(value: unknown): readonly MasteringSequenceV23[] {
	if (!Array.isArray(value)) throw new TypeError('project.masteringSequences must be an array');
	if (admittedMasteringOrders.has(value)) return value as readonly MasteringSequenceV23[];
	if (value.length > MASTERING_SEQUENCE_LIMITS.maximumEntries) {
		throw new RangeError('project.masteringSequences exceeds its maximum count');
	}
	const sequences = value.map((sequence) => createMasteringSequenceV23(sequence));
	const seen = new Set<string>();
	for (const sequence of sequences) {
		if (seen.has(sequence.id)) {
			throw new RangeError(`Mastering sequence ${sequence.id} is listed more than once`);
		}
		seen.add(sequence.id);
	}
	Object.freeze(sequences);
	// Canonical entries are immutable. Opaque extension descendants can stay mutable.
	if (sequences.every(({ opaqueExtensions }) => Object.values(opaqueExtensions)
		.every(extension => !isObjectValue(extension)))) {
		admittedMasteringOrders.add(sequences);
	}
	return sequences;
}

function validateAdditions(project: Record<string, unknown>): void {
	const masteringSequences = normalizeSoundscaperMasteringSequences(
		readClosedDomainField(project, 'masteringSequences', 'Soundscaper project'),
	);
	validateMasteringTimelineOwners(masteringSequences, project.sequences as SoundscaperProject['sequences']);
	normalizeSoundscaperNativePluginStates(
		readClosedDomainField(project, 'nativePluginStates', 'Soundscaper project'),
	);
	const assets = normalizeAssistanceAssetReferencesV1(
		readClosedDomainField(project, 'assistanceAssets', 'Soundscaper project'),
	);
	validateAssistanceAssetSourceBindingsV1(assets, project.sources);
	validateTrackPlaylists(project, validateSoundscaperProject, prepareSoundscaperPlaylistValidation);
	validateSubprojectLinks(project);
	validateSessionSnapshots(project, validateSoundscaperProject);
}

function validateMasteringTimelineOwners(mastering: readonly MasteringSequenceV23[], timelines: SoundscaperProject['sequences']): void {
	if (mastering.length === 0) return;
	const owners = new Set<string>();
	for (const { sequenceId } of mastering) owners.add(sequenceId);
	// The hierarchy has already validated each timeline. Stop when all referenced owners are present.
	for (const { id } of timelines) {
		owners.delete(id);
		if (owners.size === 0) return;
	}
	const missing = mastering.find(({ sequenceId }) => owners.has(sequenceId))!;
	throw new ReferenceError(`Mastering sequence ${missing.id} references missing timeline sequence ${missing.sequenceId}`);
}
