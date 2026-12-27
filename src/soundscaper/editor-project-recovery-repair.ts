/* SPDX-License-Identifier: AGPL-3.0-only */

import { authoredAdmChannelCount, validateAdmAuthoredRouting, type RoutingProject } from '../common/editor/adm-project-metadata.ts';
import type { AssistanceTranscriptAssetReferenceV1 } from '../common/editor/assistance/assistance-asset-reference-v1.ts';
import { exactRecordIdIndex } from '../common/editor/exact-record-id-index.ts';
import type { ProjectRecoveryReasonCode } from '../common/editor/project-recovery-reason.ts';
import { normalizeMixerGraphV21, type MixerGraphV21 } from '../common/editor/mixer-graph-v21.ts';
import { validatePersistedAudioEffects } from '../common/editor/persisted-audio-effect-validation.ts';
import { serializeScapeProjectDocument } from '../common/editor/scape-project-document.ts';
import { sameProjectSnapshot } from '../common/editor/storage/project-snapshot-equality.ts';
import { normalizeProjectFeatureRequirements } from '../common/editor/project-feature-requirements.ts';
import { reconcileProjectOwnedFeatureRequirements } from '../common/editor/project-owned-feature-requirements.ts';
import {
	SOUNDSCAPER_NATIVE_PLUGIN_STATE_LIMITS, type SoundscaperNativePluginStateBody,
} from './editor-native-plugin-state.ts';
import { reconcileSoundscaperProjectFeatureRequirements } from './editor-project-feature-requirements.ts';
import { createSoundscaperProject, validateSoundscaperProject, type SoundscaperProject } from './editor-project.ts';
import { isCurrentProjectSchemaIdentity, SOUNDSCAPER_PROJECT_SCHEMA_FAMILY } from '../common/editor/project-schema-identity.ts';
import { repairSoundscaperRecoveryMediaLanes, restoreSoundscaperRecoveryClipGroups } from './editor-project-recovery-clip-groups.ts';
import { createSoundscaperRecoveryAutomationRepair } from './editor-project-recovery-automation.ts';
import { inferSoundscaperRecoveryFreezeMetadata, repairSoundscaperRecoveryFreezeMetadata, restoreSoundscaperRecoveryFreezes } from './editor-project-recovery-freeze.ts';
import {
	createNativeBodyKindRepair, repairAudioTranscriptTiming, restoreSoundscaperRecoverySources,
	restoreVerifiedRecoveryAudioSourceFields, type SoundscaperRecoveryAudioSourceRepair,
} from './editor-project-recovery-media.ts';
import {
	restoreRecoveryCollection, restoreRecoveryLoop, restoreRecoveryRecord, restoreRecoveryTiming,
	restoreSoundscaperRecoveryAlternatives, restoreSoundscaperRecoveryAnnotations, restoreSoundscaperRecoveryMastering,
	restoreSoundscaperRecoveryProjectBin, restoreSoundscaperRecoverySequences, type RecoverySectionAdmission,
} from './editor-project-recovery-sections.ts';
import { repairSoundscaperRecoveryTakeMedia, restoreSoundscaperRecoveryTakeGroups } from './editor-project-recovery-takes.ts';
import { repairSoundscaperRecoverySequenceNames } from './editor-project-recovery-timing.ts';
import {
	createSoundscaperRecoveryTrackTypeInference, repairSoundscaperRecoveryFolderPresentation,
	repairSoundscaperRecoveryTrackTypes, restoreSoundscaperRecoveryTracks,
} from './editor-project-recovery-tracks.ts';
import type { SoundscaperProjectRecoveryChange } from './editor-project-recovery-types.ts';
import {
	repairSoundscaperRecoveryVideoClipOwnership, restoreVerifiedRecoveryVideoSourceFields,
	videoClipOwnershipAtRecoveredClocks, withRecoveredVideoClipOwnership,
	type SoundscaperRecoveryVideoClipRepair, type SoundscaperRecoveryVideoSourceRepair,
} from './editor-project-recovery-video.ts';

type RecordValue = Record<string, unknown>;
interface RecoveryMediaEvidence {
	readonly verifiedVideoOriginals: ReadonlySet<string>;
	readonly videoSourceRepairs?: ReadonlyMap<string, SoundscaperRecoveryVideoSourceRepair>;
	readonly audioSourceRepairs?: ReadonlyMap<string, SoundscaperRecoveryAudioSourceRepair>;
	hasVerifiedAudioOriginal?(id: string): boolean;
	hasVerifiedAudioTranscript?(reference: Readonly<AssistanceTranscriptAssetReferenceV1>): boolean;
	hasVerifiedNativePluginStateBody?(body: Readonly<SoundscaperNativePluginStateBody>): boolean;
}

export interface SoundscaperProjectRepair {
	readonly project: SoundscaperProject;
	readonly changes: readonly SoundscaperProjectRecoveryChange[];
}

/** Salvage only current owning-family data. Every admitted result passes the production validator. */
export function repairSoundscaperProject(value: unknown, availableSourceIds: ReadonlySet<string>,
	mediaEvidence?: RecoveryMediaEvidence,
): SoundscaperProjectRepair {
	const original = record(value);
	if (!original || !isCurrentProjectSchemaIdentity(original, SOUNDSCAPER_PROJECT_SCHEMA_FAMILY)) {
		throw new Error('Recovery supports only the current Soundscaper project schema.');
	}
	// Reuse the maintained codec's bounded graph traversal; never invoke accessors or repair future data.
	serializeScapeProjectDocument(original);
	const raw = structuredClone(original);
	if (typeof raw.id !== 'string' || !raw.id.trim()) throw new Error('The damaged project has no recoverable identity.');
	const changes: SoundscaperProjectRecoveryChange[] = [];
	const note = (path: string, reason: string, reasonCode: ProjectRecoveryReasonCode = 'data-reset'): void => { changes.push({ path, reason, reasonCode }); };
	const available = new Set<string>();
	const sources = values(raw.sources);
	const sourceSlots: number[] = [];
	const firstSourceById = new Map<string, RecordValue>();
	const ambiguousIds = new Set<string>();
	for (const value of sources) {
		const source = record(value);
		if (typeof source?.id !== 'string') continue;
		const first = firstSourceById.get(source.id);
		if (!first) firstSourceById.set(source.id, source);
		else if (!sameProjectSnapshot(first, source)) ambiguousIds.add(source.id);
	}
	raw.sources = sources.filter((source, index) => {
		const candidate = record(source);
		const sourceId = candidate?.id;
		const path = `sources[${String(index)}]`;
		if (candidate && typeof sourceId === 'string' && availableSourceIds.has(sourceId)) {
			// Clips name only an ID. Proof of one conflicting body cannot identify the intended source.
			if (ambiguousIds.has(sourceId)) {
				note(path, 'Removed media with an ambiguous source ID.', 'media-unavailable');
				return false;
			}
			if (available.has(sourceId)) {
				note(path, 'Removed a repeated copy of the same media record.');
				return false;
			}
			const videoRepair = mediaEvidence?.videoSourceRepairs?.get(sourceId);
			if (videoRepair && (candidate.kind === 'video' || !Object.hasOwn(candidate, 'kind'))) {
				restoreVerifiedRecoveryVideoSourceFields(candidate, videoRepair, (field, reason) => note(`${path}.${field}`, reason));
			}
			const audioRepair = mediaEvidence?.audioSourceRepairs?.get(sourceId);
			if (audioRepair) {
				restoreVerifiedRecoveryAudioSourceFields(candidate, audioRepair, (field, reason) => note(`${path}.${field}`, reason));
			}
			if (typeof candidate.name !== 'string' || !candidate.name.trim()) {
				candidate.name = sourceId;
				if (candidate.kind === 'audio') note(`${path}.name`, 'Reset an invalid media name; verified audio remains available.', 'media-name-reset');
				else note(`${path}.name`, 'Reset an invalid media name; verified video remains available.');
			}
			available.add(sourceId);
			sourceSlots.push(index);
			return true;
		}
		note(path, 'Removed media that is missing or unreadable.', 'media-unavailable');
		return false;
	});
	const clipSlots: number[] = [];
	const binSlots: number[] = [];
	raw.clips = repairClips(raw.clips, 'clips', available, clipSlots, note);
	const bin = record(raw.projectBin);
	const savedBinClips = values(bin?.clips);
	if (bin) raw.projectBin = { ...bin, clips: repairClips(bin.clips, 'projectBin.clips', available, binSlots, note) };
	const savedTakeGroups = raw.takeGroups;
	const takeGroupSlots: number[] = [];
	raw.takeGroups = repairSoundscaperRecoveryTakeMedia(savedTakeGroups, available, 'takeGroups', note, takeGroupSlots);
	const clipIds = ids(raw.clips);
	const trackIds = ids(raw.tracks);
	raw.tracks = values(raw.tracks).map((value, index) => {
		const track = record(value);
		if (!track) return value;
		const result = { ...track };
		if (Object.hasOwn(result, 'clipIds')) result.clipIds = references(result.clipIds, clipIds);
		if (Object.hasOwn(result, 'effects')) result.effects = repairEffects(result.effects, `tracks[${String(index)}].effects`, note);
		return result;
	});
	const master = record(raw.master);
	if (master) raw.master = { ...master, effects: repairEffects(master.effects, 'master.effects', note) };
	raw.selection = repairSelection(repairSelectionTime(raw.selection, note), trackIds, clipIds, ids(raw.timelineAnnotations));
	raw.view = repairView(raw.view, trackIds);
	try {
		reconcileRequirements(raw);
		validateSoundscaperProject(raw);
		return report(original, raw as unknown as SoundscaperProject, changes);
	} catch { /* Rebuild damaged sections independently from a valid empty authority. */ }
	const noteRepairedSequenceNames = (slots: readonly number[]): void => {
		for (const index of slots) note(`sequences[${String(index)}].name`, 'Restored a missing sequence name from its stable ID.');
	};
	const repairedSequenceNames = repairSoundscaperRecoverySequenceNames(original, available);
	if (repairedSequenceNames) {
		noteRepairedSequenceNames(repairedSequenceNames.slots);
		return report(original, repairedSequenceNames.project, changes);
	}
	const hasVerifiedAudio = (id: string): boolean => available.has(id) && (mediaEvidence?.hasVerifiedAudioOriginal?.(id) ?? true);
	const freezeMetadataRepairs = inferSoundscaperRecoveryFreezeMetadata(original, hasVerifiedAudio);
	const repairedFreeze = repairSoundscaperRecoveryFreezeMetadata(original, available, freezeMetadataRepairs);
	if (repairedFreeze) {
		for (const { index, field, reason } of repairedFreeze.edits) note(`tracks[${String(index)}].audioFreeze.${field}`, reason);
		return report(original, repairedFreeze.project, changes);
	}
	const trackTypeInference = createSoundscaperRecoveryTrackTypeInference(original, hasVerifiedAudio, mediaEvidence?.verifiedVideoOriginals);
	const repairedTrackTypes = repairSoundscaperRecoveryTrackTypes(original, available, trackTypeInference);
	if (repairedTrackTypes) {
		for (const { index, reason } of repairedTrackTypes.edits) note(`tracks[${String(index)}].type`, reason);
		return report(original, repairedTrackTypes.project, changes);
	}
	const repairedLanes = repairSoundscaperRecoveryMediaLanes(original, raw.sources, hasVerifiedAudio);
	if (repairedLanes) {
		for (const index of repairedLanes.slots) note(`tracks[${String(index)}].laneGroupId`, 'Restored the missing media lane group from its verified linked clips.');
		return report(original, repairedLanes.project, changes);
	}
	const repairedVideoClips = mediaEvidence?.verifiedVideoOriginals.size
		? repairSoundscaperRecoveryVideoClipOwnership(original, raw, clipSlots, mediaEvidence.verifiedVideoOriginals,
			track => trackTypeInference.infer(track)?.type === 'video') : [];
	const noteRepairedVideoOwnership = (repairs: readonly SoundscaperRecoveryVideoClipRepair[], accepted?: ReadonlySet<string>): void => {
		for (const { index, clip, fields } of repairs) {
			if (accepted && !accepted.has(clip.id)) continue;
			for (const field of fields) note(`clips[${String(index)}].${field}`, field === 'kind'
				? 'Restored the missing picture kind from its verified original and saved video track.'
				: 'Restored the missing picture sequence from its saved track ownership.');
		}
	};
	const admitRepairedVideo = (candidate: RecordValue): SoundscaperProject | null => {
		try {
			reconcileRequirements(candidate);
			return validateSoundscaperProject(candidate) ? candidate : null;
		} catch { return null; }
	};
	const repairedVideoProject = repairedVideoClips.length || mediaEvidence?.videoSourceRepairs?.size
		? withRecoveredVideoClipOwnership(raw, repairedVideoClips) : null;
	const completeVideoRepair = repairedVideoProject && admitRepairedVideo(repairedVideoProject);
	const jointPictureRepair = !completeVideoRepair && repairedVideoProject
		? repairSoundscaperRecoveryTrackTypes(repairedVideoProject, available, trackTypeInference) : null;
	const completePictureProject = completeVideoRepair ?? jointPictureRepair?.project;
	if (completePictureProject) {
		noteRepairedVideoOwnership(repairedVideoClips);
		for (const { index, reason } of jointPictureRepair?.edits ?? []) note(`tracks[${String(index)}].type`, reason);
		return report(original, completePictureProject, changes);
	}
	const repairedAdm = repairAuthoredAdmWidth(raw);
	if (repairedAdm) {
		note('masterChannels', 'Restored the missing master channel count from the admitted authored ADM programme.');
		return report(original, repairedAdm, changes);
	}

	let project = createSoundscaperProject({
		id: raw.id, title: typeof raw.title === 'string' ? raw.title : 'Recovered project',
		sampleRate: integer(raw.sampleRate, 1, 768_000, 48_000),
		masterChannels: integer(raw.masterChannels, 1, 64, 2),
	});
	const attempt: RecoverySectionAdmission = (path, update, relationships = false, reportFailure = true) => {
		const draft = structuredClone(project) as unknown as RecordValue;
		try {
			update(draft);
			if (relationships) rebuildRelations(draft);
			reconcileRequirements(draft);
			validateSoundscaperProject(draft);
			project = draft as unknown as SoundscaperProject;
			return true;
		} catch (error) {
			const reportFailureTo = typeof reportFailure === 'function' ? reportFailure : reportFailure && note;
			if (reportFailureTo) reportFailureTo(path, `Removed or reset invalid data: ${error instanceof Error ? error.message : String(error)}`);
			return false;
		}
	};
	// Prove the complete authored relationships before recovering metadata separately.
	const videoRepairWithDefaultMetadata = repairedVideoProject && record(raw.metadata)
		? admitRepairedVideo({ ...repairedVideoProject, metadata: project.metadata }) : null;
	const namesRepairWithDefaultMetadata = !videoRepairWithDefaultMetadata && record(raw.metadata)
		? repairSoundscaperRecoverySequenceNames({ ...original, metadata: project.metadata }, available) : null;
	const projectWithDefaultMetadata = videoRepairWithDefaultMetadata ?? namesRepairWithDefaultMetadata?.project;
	if (projectWithDefaultMetadata) {
		project = projectWithDefaultMetadata;
		restoreRecoveryRecord('metadata', raw.metadata, attempt, note);
		restoreSoundscaperRecoveryAlternatives(raw.metadata, project.sources, attempt, note);
		if (namesRepairWithDefaultMetadata) noteRepairedSequenceNames(namesRepairWithDefaultMetadata.slots);
		else noteRepairedVideoOwnership(repairedVideoClips);
		return report(original, project, changes);
	}
	for (const field of ['revision', 'createdAt', 'updatedAt', 'snap', 'timeDisplay'] as const) {
		attempt(field, draft => { draft[field] = raw[field]; });
	}
	restoreRecoveryLoop(raw.loop, attempt, note);
	attempt('opaqueExtensions', draft => { draft.opaqueExtensions = raw.opaqueExtensions; });
	restoreRecoveryTiming(raw, attempt, note);
	restoreRecoveryRecord('metadata', raw.metadata, attempt, note);
	restoreRecoveryRecord('master', raw.master, attempt, note);
	restoreSoundscaperRecoverySources(values(raw.sources), sourceSlots, attempt, note, hasVerifiedAudio, mediaEvidence?.verifiedVideoOriginals);
	// Recover sequence clocks first; hierarchy and ownership are rebuilt as tracks are admitted.
	restoreSoundscaperRecoverySequences(raw, attempt, note);
	restoreSoundscaperRecoveryTracks(raw, project, attempt, note, trackTypeInference);
	const acceptedTracks = ids(project.tracks);
	const exactPictureRepairs = videoClipOwnershipAtRecoveredClocks(repairedVideoClips, original.sampleRate, project);
	restoreSoundscaperRecoveryClipGroups(withRecoveredVideoClipOwnership(raw, exactPictureRepairs), acceptedTracks, attempt, note, clipSlots, {
		saved: original, sampleRate: project.sampleRate, tempoMap: project.tempoMap, hasVerifiedAudio,
		infersAudioTrack: track => trackTypeInference.infer(track)?.type === 'audio',
	});
	if (exactPictureRepairs.length) noteRepairedVideoOwnership(exactPictureRepairs, ids(project.clips));
	const binClips = values(record(raw.projectBin)?.clips);
	restoreSoundscaperRecoveryProjectBin(savedBinClips, binClips, binSlots, attempt, note);
	restoreSoundscaperRecoveryAnnotations(raw.timelineAnnotations, attempt, note);
	restoreSoundscaperRecoveryTakeGroups(raw.takeGroups, savedTakeGroups, takeGroupSlots, attempt, note);
	for (const field of ['nativePluginStates', 'assistanceAssets'] as const) {
		const items = values(raw[field]);
		if (items.length > 1 && attempt(field, draft => { draft[field] = items; }, false, false)) continue;
		const repairNativeBodyKind = field === 'nativePluginStates' && mediaEvidence?.hasVerifiedNativePluginStateBody && items.length <= SOUNDSCAPER_NATIVE_PLUGIN_STATE_LIMITS.maximumEntries
			? createNativeBodyKindRepair(items, mediaEvidence) : null;
		let byId: ReadonlyMap<unknown, RecordValue | null> | undefined;
		for (const [index, item] of items.entries()) {
			const path = `${field}[${String(index)}]`;
			const append = (value: unknown, reportFailure = true): boolean => attempt(path, draft => {
				draft[field] = [...values(draft[field]), value];
			}, false, reportFailure);
			const repairedState = repairNativeBodyKind?.(item);
			if (repairedState && append(repairedState, false)) {
				note(`${path}.stateBody.kind`, 'Restored the missing kind of the verified native plug-in state body.');
				continue;
			}
			const reference = field === 'assistanceAssets' ? record(item) : null;
			if (mediaEvidence?.hasVerifiedAudioTranscript && reference?.kind === 'transcript-v1' && typeof reference.id === 'string'
				&& !Object.hasOwn(reference, 'sourceVideoTimingSha256')) {
				byId ??= exactRecordIdIndex(items.map(record).filter(candidate => candidate !== null));
				const repaired = byId.get(reference.id) === reference ? repairAudioTranscriptTiming(reference, mediaEvidence) : null;
				if (repaired && append(repaired, false)) {
					note(`${path}.sourceVideoTimingSha256`, 'Restored the missing audio-only transcript timing field.');
					continue;
				}
			}
			append(item);
		}
	}
	restoreSoundscaperRecoveryMastering(raw.masteringSequences, project, attempt, note);
	// Folders and their buses are one graph invariant. Restore them together before
	// admitting automation, whose addresses may point at those mixer nodes.
	const savedSequences = new Map<unknown, RecordValue>();
	for (const value of values(raw.sequences)) {
		const sequence = record(value);
		if (sequence && !savedSequences.has(sequence.id)) savedSequences.set(sequence.id, sequence);
	}
	const restoreHierarchy = (draft: RecordValue, folders: unknown = raw.trackFolders): void => {
		draft.trackFolders = folders;
		draft.sequences = values(draft.sequences).map((value) => {
			const sequence = record(value)!;
			const saved = savedSequences.get(sequence.id);
			if (!saved) return sequence;
			const trackNodes = values(saved.trackNodes).filter((value) => {
				const node = record(value);
				return node?.kind !== 'track' || acceptedTracks.has(String(node.id));
			});
			const trackIds = trackNodes.flatMap(node => record(node)?.kind === 'track' ? [record(node)?.id] : []);
			return { ...sequence, trackNodes, trackIds };
		});
		const byId = new Map(values(draft.tracks).map(track => [record(track)?.id, track]));
		const hierarchyIds = values(draft.sequences).flatMap(sequence => values(record(sequence)?.trackIds));
		if (hierarchyIds.length === byId.size && new Set(hierarchyIds).size === byId.size && hierarchyIds.every(id => byId.has(id))) {
			draft.tracks = hierarchyIds.map(id => byId.get(id));
		}
	};
	const hierarchyPath = 'trackFolders, sequences, mixer';
	const admitHierarchy = (folders: unknown): boolean => attempt(hierarchyPath, draft => {
		restoreHierarchy(draft, folders);
		draft.mixer = raw.mixer;
	}, false, false);
	let admittedHierarchy = admitHierarchy(raw.trackFolders);
	if (!admittedHierarchy) {
		const repairedFolders = repairSoundscaperRecoveryFolderPresentation(raw.trackFolders);
		if (repairedFolders && admitHierarchy(repairedFolders.folders)) {
			admittedHierarchy = true;
			for (const { index, field, reason } of repairedFolders.resets) note(`trackFolders[${String(index)}].${field}`, reason);
		}
	}
	if (!admittedHierarchy) {
		attempt('trackFolders, sequences', (draft) => {
			restoreHierarchy(draft);
			draft.mixer = createSoundscaperProject({ ...draft, mixer: undefined, tracks: values(draft.tracks) as RecordValue[] }).mixer;
		});
		const repairedRacks = repairMixerRacks(raw.mixer, project.mixer.schemaVersion);
		const repairedLevels = repairMixerRouteLevels(repairedRacks?.mixer ?? raw.mixer, project.mixer);
		const repairedMixer = repairedLevels?.mixer ?? repairedRacks?.mixer;
		if (repairedMixer && attempt('mixer', draft => { draft.mixer = repairedMixer; }, false, false)) {
			for (const { path, reason } of repairedRacks?.omissions ?? []) note(path, reason, 'effect-removed');
			for (const index of repairedLevels?.resetLevels ?? []) note(`mixer.edges[${String(index)}].level`, 'Reset an invalid route level to its default.');
		} else {
			attempt('mixer', (draft) => { draft.mixer = raw.mixer; });
		}
	}
	restoreRecoveryCollection('automationLanes', raw.automationLanes, attempt, note,
		createSoundscaperRecoveryAutomationRepair(raw.automationLanes, project, note));
	restoreSoundscaperRecoveryFreezes(raw.tracks, acceptedTracks, attempt, freezeMetadataRepairs, note);
	const selection = repairSelection(raw.selection, acceptedTracks, ids(project.clips), ids(project.timelineAnnotations));
	const spectral = record(selection)?.frequencyRange != null;
	const restoredSelection = attempt('selection', draft => { draft.selection = selection; }, false, !spectral);
	if (!restoredSelection && spectral && attempt('selection', draft => {
		draft.selection = { ...record(selection), frequencyRange: null };
	})) note('selection.frequencyRange', 'Cleared an invalid spectral range while preserving the time selection.');
	restoreRecoveryRecord('view', repairView(raw.view, acceptedTracks), attempt, note);
	attempt('featureRequirements', draft => { draft.featureRequirements = raw.featureRequirements; });
	restoreSoundscaperRecoveryAlternatives(raw.metadata, project.sources, attempt, note);
	validateSoundscaperProject(project);
	return report(original, project, changes);
}

/** Restore an absent width only when both the exact project and its authored delivery routing admit. */
function repairAuthoredAdmWidth(raw: RecordValue): SoundscaperProject | null {
	if (Object.hasOwn(raw, 'masterChannels')) return null;
	try {
		const masterChannels = authoredAdmChannelCount(record(raw.metadata)?.adm);
		if (masterChannels === null) return null;
		const candidate = { ...raw, masterChannels };
		reconcileRequirements(candidate);
		if (!validateSoundscaperProject(candidate)) return null;
		return validateAdmAuthoredRouting(candidate.metadata.adm, candidate as unknown as RoutingProject).length ? null : candidate;
	} catch { return null; }
}

function mixerValidationEnvelope(schemaVersion: MixerGraphV21['schemaVersion']): MixerGraphV21 {
	return { schemaVersion, groups: [], sends: [], cues: [], vcas: [], outputs: [], edges: [] };
}

function repairMixerRacks(value: unknown, schemaVersion: MixerGraphV21['schemaVersion']): Readonly<{
	mixer: RecordValue;
	omissions: readonly Pick<SoundscaperProjectRecoveryChange, 'path' | 'reason'>[];
}> | null {
	const mixer = record(value);
	if (!mixer) return null;
	const envelope = mixerValidationEnvelope(schemaVersion);
	const omissions: Pick<SoundscaperProjectRecoveryChange, 'path' | 'reason'>[] = [];
	const repaired = { ...mixer };
	for (const field of ['groups', 'sends', 'cues'] as const) {
		if (!Array.isArray(mixer[field])) continue;
		repaired[field] = values(mixer[field]).map((value, index) => {
			const strip = record(value);
			if (!strip || !Array.isArray(strip.effects) || strip.effects.length === 0) return value;
			try {
				normalizeMixerGraphV21({ ...envelope, [field]: [strip] });
				return value;
			} catch { /* Isolate malformed effects only on a structurally valid strip. */ }
			const emptyStrip = { ...strip, effects: [] };
			try { normalizeMixerGraphV21({ ...envelope, [field]: [emptyStrip] }); }
			catch { return value; }
			const effects = values(strip.effects).filter((effect, effectIndex) => {
				try {
					normalizeMixerGraphV21({ ...envelope, [field]: [{ ...emptyStrip, effects: [effect] }] });
					return true;
				} catch (error) {
					const path = `mixer.${field}[${String(index)}].effects[${String(effectIndex)}]`;
					const message = error instanceof Error ? error.message.replace(`mixerGraphV21.${field}[0].effects[0]`, path) : String(error);
					omissions.push({ path, reason: `Removed an invalid effect: ${message}` });
					return false;
				}
			});
			return effects.length === strip.effects.length ? value : { ...emptyStrip, effects };
		});
	}
	return omissions.length ? { mixer: repaired, omissions } : null;
}

function repairMixerRouteLevels(value: unknown, defaults: MixerGraphV21): Readonly<{ mixer: RecordValue; resetLevels: readonly number[] }> | null {
	const mixer = record(value);
	if (!mixer || !Array.isArray(mixer.edges)) return null;
	const defaultById = new Map(defaults.edges.map(edge => [edge.id, edge]));
	const envelope = mixerValidationEnvelope(defaults.schemaVersion);
	const resetLevels: number[] = [];
	const edges = values(mixer.edges).map((value, index) => {
		const edge = record(value);
		if (typeof edge?.id !== 'string') return value;
		const fallback = defaultById.get(edge.id);
		if (!fallback || edge.kind !== fallback.kind || edge.level === fallback.level
			|| !sameProjectSnapshot(edge.source, fallback.source) || !sameProjectSnapshot(edge.destination, fallback.destination)) return value;
		try {
			normalizeMixerGraphV21({ ...envelope, edges: [edge] });
			return value;
		} catch {
			// The complete graph is still admitted atomically with every other authored field intact.
			resetLevels.push(index);
			return { ...edge, level: fallback.level };
		}
	});
	return resetLevels.length ? { mixer: { ...mixer, edges }, resetLevels } : null;
}

function repairSelectionTime(value: unknown, note: (path: string, reason: string) => void): unknown {
	const selection = record(value);
	if (!selection) return value;
	const start = integer(selection.startFrame, 0, Number.MAX_SAFE_INTEGER, -1);
	const end = integer(selection.endFrame, 0, Number.MAX_SAFE_INTEGER, -1);
	if (start >= 0 && end >= start) return selection;
	const cursor = start >= 0 ? start : Math.max(end, 0);
	if (start < 0) note('selection.startFrame', 'Reset the invalid start of the time selection.');
	if (end !== cursor) note('selection.endFrame', 'Reset the invalid end of the time selection.');
	return { ...selection, startFrame: cursor, endFrame: cursor };
}

function repairSelection(value: unknown, tracks: ReadonlySet<string>, clips: ReadonlySet<string>, annotations: ReadonlySet<string>): unknown {
	const selection = record(value);
	return selection ? { ...selection, trackIds: references(selection.trackIds, tracks),
		clipIds: references(selection.clipIds, clips), annotationIds: references(selection.annotationIds, annotations),
	} : value;
}

function repairView(value: unknown, tracks: ReadonlySet<string>): unknown {
	const view = record(value);
	return view ? { ...view, selectedTrackIds: references(view.selectedTrackIds, tracks) } : value;
}

function rebuildRelations(draft: RecordValue): void {
	const tracks = values(draft.tracks).map(record).filter((track): track is RecordValue => track !== null);
	const primaryId = String(draft.primarySequenceId);
	const allTrackIds = new Set(tracks.map((track) => String(track.id)));
	const assigned = new Set(values(draft.sequences).flatMap((value) => references(record(value)?.trackIds, allTrackIds)));
	const sequences = values(draft.sequences).map((value) => {
		const sequence = record(value)!;
		const trackIds = references(sequence.trackIds, allTrackIds);
		if (sequence.id === primaryId) trackIds.push(...[...allTrackIds].filter((id) => !assigned.has(id)));
		return { ...sequence, trackIds, trackNodes: trackIds.map((id) => ({ kind: 'track', id, parentFolderId: null })) };
	});
	draft.sequences = sequences;
	const factory = createSoundscaperProject({
		id: String(draft.id), sampleRate: Number(draft.sampleRate), masterChannels: Number(draft.masterChannels),
		tracks, sources: values(draft.sources) as RecordValue[], clips: values(draft.clips) as RecordValue[],
		sequences, primarySequenceId: primaryId,
		tempo: record(draft.tempo) ?? {}, tempoMap: draft.tempoMap, signatureMap: draft.signatureMap,
	});
	draft.mixer = factory.mixer;
}

function reconcileRequirements(draft: RecordValue): void {
	const empty = { schemaVersion: 2 as const, requirements: [] };
	draft.featureRequirements = reconcileSoundscaperProjectFeatureRequirements(draft,
		reconcileProjectOwnedFeatureRequirements(draft, normalizeProjectFeatureRequirements(draft.featureRequirements ?? empty, { ...draft, sources: values(draft.sources) as RecordValue[], clips: values(draft.clips) as RecordValue[], tracks: values(draft.tracks) as RecordValue[] })));
}
function repairEffects(value: unknown, path: string, note: (path: string, reason: string, reasonCode?: ProjectRecoveryReasonCode) => void): unknown[] {
	const result: unknown[] = [];
	const ids = new Set<string>();
	for (const [index, effect] of values(value).entries()) {
		const slot = `${path}[${String(index)}]`;
		const id = record(effect)?.id;
		if (typeof id === 'string' && ids.has(id)) {
			note(slot, `Removed an invalid effect: ${path} cannot contain duplicate IDs: ${id}.`, 'effect-removed');
			continue;
		}
		try {
			validatePersistedAudioEffects([effect], path);
			if (typeof id === 'string') ids.add(id);
			result.push(effect);
		} catch (error) {
			const message = error instanceof Error ? error.message.replace(`${path}[0]`, slot) : String(error);
			note(slot, `Removed an invalid effect: ${message}`, 'effect-removed');
		}
	}
	return result;
}
function repairClips(value: unknown, path: 'clips' | 'projectBin.clips', available: ReadonlySet<string>, slots: number[],
	note: (path: string, reason: string, reasonCode?: ProjectRecoveryReasonCode) => void): unknown[] {
	return values(value).filter((value, index) => {
		const clip = record(value);
		const item = `${path}[${String(index)}]`;
		if (typeof clip?.sourceId !== 'string' || !available.has(clip.sourceId)) {
			note(item, 'Removed a clip whose media is unavailable.', path === 'clips' ? 'clip-media-unavailable' : 'bin-media-unavailable');
			return false;
		}
		if (clip.kind === 'audio' && Object.hasOwn(clip, 'effects')) clip.effects = repairEffects(clip.effects, `${item}.effects`, note);
		slots.push(index);
		return true;
	});
}
function report(original: RecordValue, project: SoundscaperProject, changes: SoundscaperProjectRecoveryChange[]): SoundscaperProjectRepair {
	const reported = new Set<string>();
	for (const { path } of changes) {
		reported.add(path);
		for (let bracket = path.indexOf('['); bracket !== -1; bracket = path.indexOf('[', bracket + 1)) {
			reported.add(path.slice(0, bracket));
		}
	}
	for (const key of new Set([...Object.keys(original), ...Object.keys(project)])) {
		if (!reported.has(key) && !sameProjectSnapshot(original[key], project[key])) {
			changes.push({ path: key, reason: 'Rebuilt or reset damaged data and references.', reasonCode: 'references-reset' });
		}
	}
	return { project, changes: Object.freeze(changes.map((change) => Object.freeze(change))) };
}
function values(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
function record(value: unknown): RecordValue | null { return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : null; }
function ids(value: unknown): Set<string> { return new Set(values(value).flatMap((value) => typeof record(value)?.id === 'string' ? [String(record(value)!.id)] : [])); }
function references(value: unknown, admitted: ReadonlySet<string>): string[] { return [...new Set(values(value).filter((id): id is string => typeof id === 'string' && admitted.has(id)))]; }
function integer(value: unknown, minimum: number, maximum: number, fallback: number): number {
	return Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum ? Number(value) : fallback;
}
