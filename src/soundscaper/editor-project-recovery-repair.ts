/* SPDX-License-Identifier: AGPL-3.0-only */

import type { ProjectRecoveryReasonCode } from '../common/editor/project-recovery-reason.ts';
import { validatePersistedAudioEffects } from '../common/editor/persisted-audio-effect-validation.ts';
import { serializeScapeProjectDocument } from '../common/editor/scape-project-document.ts';
import { sameProjectSnapshot } from '../common/editor/storage/project-snapshot-equality.ts';
import { normalizeProjectFeatureRequirements } from '../common/editor/project-feature-requirements.ts';
import { reconcileProjectOwnedFeatureRequirements } from '../common/editor/project-owned-feature-requirements.ts';
import { reconcileSoundscaperProjectFeatureRequirements } from './editor-project-feature-requirements.ts';
import { createSoundscaperProject, validateSoundscaperProject, type SoundscaperProject } from './editor-project.ts';
import { isCurrentProjectSchemaIdentity, SOUNDSCAPER_PROJECT_SCHEMA_FAMILY } from '../common/editor/project-schema-identity.ts';
import { restoreSoundscaperRecoveryClipGroups } from './editor-project-recovery-clip-groups.ts';
import { restoreRecoveryRecord, restoreSoundscaperRecoveryAlternatives, restoreSoundscaperRecoverySequences } from './editor-project-recovery-sections.ts';
import type { SoundscaperProjectRecoveryChange } from './editor-project-recovery-types.ts';

type RecordValue = Record<string, unknown>;
export interface SoundscaperProjectRepair {
	readonly project: SoundscaperProject;
	readonly changes: readonly SoundscaperProjectRecoveryChange[];
}

/** Salvage only current owning-family data. Every admitted result passes the production validator. */
export function repairSoundscaperProject(value: unknown, availableSourceIds: ReadonlySet<string>): SoundscaperProjectRepair {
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
			if (typeof candidate.name !== 'string' || !candidate.name.trim()) {
				candidate.name = sourceId;
				if (candidate.kind === 'audio') note(`${path}.name`, 'Reset an invalid media name; verified audio remains available.', 'media-name-reset');
				else note(`${path}.name`, 'Reset an invalid media name; verified video remains available.');
			}
			available.add(sourceId); return true;
		}
		note(path, 'Removed media that is missing or unreadable.', 'media-unavailable');
		return false;
	});
	raw.clips = repairClips(raw.clips, 'clips', available, note);
	const bin = record(raw.projectBin);
	if (bin) raw.projectBin = { ...bin, clips: repairClips(bin.clips, 'projectBin.clips', available, note) };
	raw.takeGroups = repairTakeMedia(raw.takeGroups, available, note);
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
	raw.selection = repairSelection(raw.selection, trackIds, clipIds, ids(raw.timelineAnnotations));
	raw.view = repairView(raw.view, trackIds);
	try {
		reconcileRequirements(raw);
		validateSoundscaperProject(raw);
		return report(original, raw as unknown as SoundscaperProject, changes);
	} catch { /* Rebuild damaged sections independently from a valid empty authority. */ }

	let project = createSoundscaperProject({
		id: raw.id, title: typeof raw.title === 'string' ? raw.title : 'Recovered project',
		sampleRate: integer(raw.sampleRate, 1, 768_000, 48_000),
		masterChannels: integer(raw.masterChannels, 1, 64, 2),
	});
	const attempt = (path: string, update: (draft: RecordValue) => void, relationships = false, reportFailure = true): boolean => {
		const draft = structuredClone(project) as unknown as RecordValue;
		try {
			update(draft);
			if (relationships) rebuildRelations(draft);
			reconcileRequirements(draft);
			validateSoundscaperProject(draft);
			project = draft as unknown as SoundscaperProject;
			return true;
		} catch (error) {
			if (reportFailure) note(path, `Removed or reset invalid data: ${error instanceof Error ? error.message : String(error)}`);
			return false;
		}
	};
	for (const fields of [
		['revision'], ['createdAt'], ['updatedAt'], ['tempo', 'tempoMap', 'signatureMap'],
		['snap'], ['timeDisplay'], ['loop'], ['opaqueExtensions'],
	] as const) {
		attempt(fields.join(', '), (draft) => { for (const field of fields) draft[field] = raw[field]; });
	}
	restoreRecoveryRecord('metadata', raw.metadata, attempt);
	restoreRecoveryRecord('master', raw.master, attempt);
	const recoveredSources = values(raw.sources);
	const acceptedSources = recoveredSources.length > 1
		&& attempt('sources', (draft) => { draft.sources = recoveredSources; }, false, false);
	if (!acceptedSources) {
		for (const [index, source] of recoveredSources.entries()) {
			attempt(`sources[${String(index)}]`, (draft) => { draft.sources = [...values(draft.sources), source]; });
		}
	}
	// Recover sequence clocks first; hierarchy and ownership are rebuilt as tracks are admitted.
	restoreSoundscaperRecoverySequences(raw, attempt);
	const sequenceIds = ids(project.sequences);
	for (const [index, value] of values(raw.tracks).entries()) {
		const track = record(value);
		if (!track) { note(`tracks[${String(index)}]`, 'Removed an invalid track.', 'track-removed'); continue; }
		const candidate = { ...track };
		if (Object.hasOwn(candidate, 'clipIds')) candidate.clipIds = [];
		delete candidate.audioFreeze;
		candidate.laneGroupId = null;
		const addTrack = (value: unknown): boolean => attempt(`tracks[${String(index)}]`, (draft) => {
			draft.tracks = [...values(draft.tracks), value];
			const owner = values(raw.sequences).map(record).find(sequence =>
				sequenceIds.has(String(sequence?.id)) && values(sequence?.trackIds).includes(candidate.id));
			draft.sequences = values(draft.sequences).map((value) => {
				const sequence = record(value)!;
				return sequence.id === (owner?.id ?? draft.primarySequenceId) ? { ...sequence, trackIds: [...values(sequence.trackIds), candidate.id] } : sequence;
			});
		}, true);
		if (addTrack(candidate)) continue;
		if (typeof track.id !== 'string' || !track.id.trim() || !['audio', 'label', 'video'].includes(String(track.type))) continue;
		const defaultTrack = createSoundscaperProject({
			id: raw.id, sampleRate: project.sampleRate, masterChannels: project.masterChannels,
			tracks: [{ id: track.id, type: track.type }],
		}).tracks[0];
		if (!addTrack(defaultTrack)) continue;
		for (const field of Object.keys(candidate)) {
			if (['id', 'type', 'clipIds', 'laneGroupId', 'audioFreeze'].includes(field)) continue;
			if (field === 'labels' && Array.isArray(candidate.labels)) {
				const restoreLabels = (labels: readonly unknown[], start: number): void => {
					const path = `tracks[${String(index)}].labels[${String(start)}]`;
					const admitted = attempt(path, draft => {
						draft.tracks = values(draft.tracks).map(value => {
							const current = record(value)!;
							return current.id === track.id ? { ...current, labels: [...values(current.labels), ...labels] } : current;
						});
					}, false, labels.length === 1);
					if (admitted || labels.length <= 1) return;
					const middle = Math.floor(labels.length / 2);
					restoreLabels(labels.slice(0, middle), start);
					restoreLabels(labels.slice(middle), start + middle);
				};
				restoreLabels(values(candidate.labels), 0);
				continue;
			}
			attempt(`tracks[${String(index)}].${field}`, (draft) => {
				draft.tracks = values(draft.tracks).map((value) => {
					const current = record(value)!;
					return current.id === track.id ? { ...current, [field]: candidate[field] } : current;
				});
			}, true);
		}
	}
	const acceptedTracks = ids(project.tracks);
	restoreSoundscaperRecoveryClipGroups(raw, acceptedTracks, attempt, note);
	for (const [index, clip] of values(record(raw.projectBin)?.clips).entries()) {
		attempt(`projectBin.clips[${String(index)}]`, (draft) => {
			draft.projectBin = { ...record(draft.projectBin), clips: [...values(record(draft.projectBin)?.clips), clip] };
		});
	}
	for (const field of ['timelineAnnotations', 'takeGroups', 'nativePluginStates', 'assistanceAssets', 'masteringSequences'] as const) {
		for (const [index, item] of values(raw[field]).entries()) {
			attempt(`${field}[${String(index)}]`, (draft) => { draft[field] = [...values(draft[field]), item]; });
		}
	}
	// Folders and their buses are one graph invariant. Restore them together before
	// admitting automation, whose addresses may point at those mixer nodes.
	const restoreHierarchy = (draft: RecordValue): void => {
		draft.trackFolders = raw.trackFolders;
		draft.sequences = values(draft.sequences).map((value) => {
			const sequence = record(value)!;
			const saved = values(raw.sequences).map(record).find((saved) => saved?.id === sequence.id);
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
	if (!attempt('trackFolders, sequences, mixer', (draft) => { restoreHierarchy(draft); draft.mixer = raw.mixer; })) {
		attempt('trackFolders, sequences', (draft) => {
			restoreHierarchy(draft);
			draft.mixer = createSoundscaperProject({ ...draft, mixer: undefined, tracks: values(draft.tracks) as RecordValue[] }).mixer;
		});
		attempt('mixer', (draft) => { draft.mixer = raw.mixer; });
	}
	for (const [index, lane] of values(raw.automationLanes).entries()) {
		attempt(`automationLanes[${String(index)}]`, (draft) => { draft.automationLanes = [...values(draft.automationLanes), lane]; });
	}
	for (const [index, value] of values(raw.tracks).entries()) {
		const track = record(value);
		if (!track || !Object.hasOwn(track, 'audioFreeze') || !acceptedTracks.has(String(track.id))) continue;
		attempt(`tracks[${String(index)}].audioFreeze`, (draft) => {
			draft.tracks = values(draft.tracks).map((value) => {
				const current = record(value)!;
				return current.id === track.id ? { ...current, audioFreeze: track.audioFreeze } : current;
			});
		});
	}
	attempt('selection', draft => {
		draft.selection = repairSelection(raw.selection, acceptedTracks, ids(draft.clips), ids(draft.timelineAnnotations));
	});
	attempt('view', draft => { draft.view = repairView(raw.view, acceptedTracks); });
	attempt('featureRequirements', draft => { draft.featureRequirements = raw.featureRequirements; });
	restoreSoundscaperRecoveryAlternatives(raw.metadata, ids(project.sources), attempt, note);
	validateSoundscaperProject(project);
	return report(original, project, changes);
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
function repairClips(value: unknown, path: 'clips' | 'projectBin.clips', available: ReadonlySet<string>,
	note: (path: string, reason: string, reasonCode?: ProjectRecoveryReasonCode) => void): unknown[] {
	return values(value).filter((value, index) => {
		const clip = record(value);
		const item = `${path}[${String(index)}]`;
		if (!clip || !available.has(String(clip.sourceId))) {
			note(item, 'Removed a clip whose media is unavailable.', path === 'clips' ? 'clip-media-unavailable' : 'bin-media-unavailable');
			return false;
		}
		if (clip.kind === 'audio' && Object.hasOwn(clip, 'effects')) clip.effects = repairEffects(clip.effects, `${item}.effects`, note);
		return true;
	});
}
function repairTakeMedia(value: unknown, available: ReadonlySet<string>, note: (path: string, reason: string, reasonCode?: ProjectRecoveryReasonCode) => void): unknown[] {
	return values(value).flatMap((value, groupIndex) => {
		const group = record(value);
		if (!group || !Array.isArray(group.takes)) return [value];
		const originalTakes = values(group.takes);
		const removedIds = new Set<string>();
		const removedLanes = new Set<string>();
		const takes = originalTakes.filter((value, index) => {
			const take = record(value);
			if (typeof take?.sourceId !== 'string' || available.has(take.sourceId)) return true;
			if (typeof take.id === 'string') removedIds.add(take.id);
			if (typeof take.laneId === 'string') removedLanes.add(take.laneId);
			note(`takeGroups[${String(groupIndex)}].takes[${String(index)}]`, 'Removed a take whose media is unavailable.', 'take-media-unavailable');
			return false;
		});
		if (takes.length === originalTakes.length) return [value];
		if (takes.length === 0) return [];
		for (const take of takes) removedLanes.delete(String(record(take)?.laneId));
		return [{ ...group, takes,
			lanes: values(group.lanes).filter(lane => !removedLanes.has(String(record(lane)?.id))),
			laneOrder: values(group.laneOrder).filter(laneId => !removedLanes.has(String(laneId))),
			compRegions: values(group.compRegions).filter(region => !removedIds.has(String(record(region)?.takeId))),
		}];
	});
}
function report(original: RecordValue, project: SoundscaperProject, changes: SoundscaperProjectRecoveryChange[]): SoundscaperProjectRepair {
	for (const key of new Set([...Object.keys(original), ...Object.keys(project)])) {
		if (!sameProjectSnapshot(original[key], project[key]) && !changes.some(({ path }) => path === key || path.startsWith(`${key}[`))) {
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
