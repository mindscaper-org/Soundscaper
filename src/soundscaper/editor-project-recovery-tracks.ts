/* SPDX-License-Identifier: AGPL-3.0-only */

import { exactRecordIdIndex } from '../common/editor/exact-record-id-index.ts';
import { sameProjectSnapshot } from '../common/editor/storage/project-snapshot-equality.ts';
import { TRACK_FOLDER_V12_DEFAULTS, TRACK_FOLDER_V12_LIMITS } from '../common/editor/track-folder-v12.ts';
import { deriveTrackIdsV12 } from '../common/editor/track-hierarchy-v12.ts';
import { createSoundscaperProject, validateSoundscaperProject, type SoundscaperProject } from './editor-project.ts';

type DataRecord = Record<string, unknown>;
type Admission = (path: string, update: (draft: DataRecord) => void, relationships?: boolean, reportFailure?: boolean) => boolean;
type LabelAnchor = 'sample' | 'musical';
type LabelRepair = Readonly<{ anchor: LabelAnchor; value: DataRecord; restoredAnchor: boolean; restoredColor: boolean }>;
type FolderPresentationReset = Readonly<{ index: number; field: 'height' | 'collapsed'; reason: string }>;
type TrackTypeRepair = Readonly<{ index: number; reason: string }>;
type InferredTrackType = Readonly<{ type: 'audio' | 'video' | 'label'; reason: string }>;

export function createSoundscaperRecoveryTrackTypeInference(saved: DataRecord, hasVerifiedAudio: (id: string) => boolean,
	verifiedVideoOriginals?: ReadonlySet<string>,
) {
	const tracks = values(saved.tracks);
	let clipsById: ReadonlyMap<unknown, DataRecord | null> | undefined;
	let sourcesById: ReadonlyMap<unknown, DataRecord | null> | undefined;
	let ownersByClipId: ReadonlyMap<unknown, Readonly<{ id: unknown; owner: unknown }> | null> | undefined;
	let sequencesById: ReadonlyMap<unknown, DataRecord | null> | undefined;
	const getClip = (id: unknown) => (clipsById ??= exactRecordIdIndex(values(saved.clips).map(record).filter(clip => clip !== null))).get(id);
	const verifiedClipType = (id: unknown): 'audio' | 'video' | null => {
		const clip = getClip(id);
		if (!clip || typeof clip.sourceId !== 'string') return null;
		const missingKind = !Object.hasOwn(clip, 'kind');
		if ((clip.kind === 'video' || missingKind) && verifiedVideoOriginals?.has(clip.sourceId)) return 'video';
		if (!(clip.kind === 'audio' || missingKind) || !hasVerifiedAudio(clip.sourceId)) return null;
		if (!missingKind) return 'audio';
		sourcesById ??= exactRecordIdIndex(values(saved.sources).map(record).filter(source => source !== null));
		if (sourcesById.get(clip.sourceId)?.kind === 'audio') return 'audio';
		return null;
	};
	const infer = (track: DataRecord): InferredTrackType | null => {
		if (Object.hasOwn(track, 'type')) return null;
		if (hasSavedLabels(track)) {
			return { type: 'label', reason: 'Restored the missing label track type from its saved labels.' };
		}
		if (Object.hasOwn(track, 'labels')) return null;
		const clipIds = values(track.clipIds);
		if (!clipIds.length) {
			if (!Array.isArray(track.clipIds) || !Array.isArray(track.effects) || typeof track.effectsActive !== 'boolean') return null;
			return { type: 'audio', reason: 'Restored the missing audio track type from its saved insert rack and controls.' };
		}
		const type = verifiedClipType(clipIds[0]);
		if (type === null || !clipIds.every(clipId => verifiedClipType(clipId) === type)) return null;
		return { type, reason: `Restored the missing ${type} track type from its saved clips.` };
	};
	const inferOriginal = (index: number, id: unknown): InferredTrackType | null => {
		const track = record(tracks[index]);
		return track && track.id === id ? infer(track) : null;
	};
	const recoverMediaType = (index: number, trackId: string, owner: string, project: SoundscaperProject): InferredTrackType | null => {
		if (saved.sampleRate !== project.sampleRate) return null;
		const repair = inferOriginal(index, trackId);
		if (!repair || repair.type === 'label') return null;
		const track = record(tracks[index])!;
		const clipIds = values(track.clipIds);
		if (clipIds.length) {
			ownersByClipId ??= exactRecordIdIndex(tracks.flatMap(value => values(record(value)?.clipIds).map(id => ({ id, owner: value }))));
			if (!clipIds.every(id => ownersByClipId?.get(id)?.owner === track)) return null;
		}
		if (repair.type === 'video') {
			sequencesById ??= exactRecordIdIndex(values(saved.sequences).map(record).filter(sequence => sequence !== null));
			const rate = project.sequences.find(({ id }) => id === owner)?.rate;
			if (!rate || !sameProjectSnapshot(sequencesById.get(owner)?.rate, rate)) return null;
		} else if (clipIds.some(id => getClip(id)?.anchor === 'musical') && !sameProjectSnapshot(saved.tempoMap, project.tempoMap)) return null;
		return repair;
	};
	return { infer, inferOriginal, recoverMediaType };
}

/** Recover absent track discriminators from authored content and the exact saved graph. */
export function repairSoundscaperRecoveryTrackTypes(saved: DataRecord, available: ReadonlySet<string>,
	inference: ReturnType<typeof createSoundscaperRecoveryTrackTypeInference>,
): Readonly<{ project: SoundscaperProject; edits: readonly TrackTypeRepair[] }> | null {
	const edits: TrackTypeRepair[] = [];
	const tracks = values(saved.tracks).map((value, index) => {
		const track = record(value);
		const repair = track && inference.inferOriginal(index, track.id);
		if (!repair) return value;
		edits.push({ index, reason: repair.reason });
		return { ...track, type: repair.type };
	});
	if (!edits.length || !values(saved.sources).every(value => {
		const source = record(value);
		return typeof source?.id === 'string' && available.has(source.id);
	})) return null;
	const candidate = { ...saved, tracks };
	try { return validateSoundscaperProject(candidate) ? { project: candidate, edits } : null; }
	catch { return null; }
}

/** Restore track controls before clips, folders, lane groups, and freeze state are reattached. */
export function restoreSoundscaperRecoveryTracks(
	raw: DataRecord, project: SoundscaperProject, attempt: Admission,
	note: (path: string, reason: string, reasonCode?: 'track-removed') => void,
	inference: ReturnType<typeof createSoundscaperRecoveryTrackTypeInference>,
): void {
	const tracks = values(raw.tracks).map(record);
	const candidates = tracks.map(track => track && trackWithoutRelationships(track));
	const sequences = new Set(project.sequences.map(sequence => sequence.id));
	const owners = trackSequenceOwners(raw.sequences, sequences, tracks);
	let tracksById: ReadonlyMap<unknown, DataRecord | null> | undefined;
	let savedClaims: ReadonlyMap<string, string | null> | undefined;
	let exactTempo: boolean | undefined;
	const admitsLabelClock = (anchor: LabelAnchor): boolean => raw.sampleRate === project.sampleRate
		&& (anchor === 'sample' || (exactTempo ??= sameProjectSnapshot(raw.tempoMap, project.tempoMap)));
	const exactSavedOwner = (track: DataRecord, trackId: string): string | null => {
		const owner = owners.get(trackId);
		if (!owner) return null;
		tracksById ??= exactRecordIdIndex(tracks.filter(track => track !== null));
		savedClaims ??= savedTrackSequenceClaims(raw.sequences);
		return tracksById.get(trackId) === track && savedClaims.get(trackId) === owner ? owner : null;
	};
	const appendTracks = (draft: DataRecord, additions: readonly unknown[]): void => {
		const bySequence = new Map<unknown, unknown[]>();
		for (const value of additions) {
			const id = record(value)?.id;
			const owner = owners.get(id) ?? draft.primarySequenceId;
			const trackIds = bySequence.get(owner);
			if (trackIds) trackIds.push(id);
			else bySequence.set(owner, [id]);
		}
		draft.tracks = [...values(draft.tracks), ...additions];
		draft.sequences = values(draft.sequences).map(value => {
			const sequence = record(value)!;
			const added = bySequence.get(sequence.id);
			return added ? { ...sequence, trackIds: [...values(sequence.trackIds), ...added] } : sequence;
		});
	};
	restoreTrackRange(candidates, 0, true);

	function restoreTrackRange(range: readonly (DataRecord | null)[], start: number, tryBatch = range.length > 8): void {
		if (tryBatch && range.length > 1 && range.every(candidate => candidate !== null)
			&& attempt('tracks', draft => { appendTracks(draft, range); }, true, false)) return;
		if (range.length <= 8) {
			for (let offset = 0; offset < range.length; offset += 1) restoreTrack(start + offset);
			return;
		}
		// Admit the earlier prefix first so any competing rows keep the same winning owner.
		const middle = Math.floor(range.length / 2);
		restoreTrackRange(range.slice(0, middle), start);
		restoreTrackRange(range.slice(middle), start + middle);
	}

	function restoreTrack(index: number): void {
		const track = tracks[index];
		const candidate = candidates[index];
		const path = `tracks[${String(index)}]`;
		if (!track || !candidate) { note(path, 'Removed an invalid track.', 'track-removed'); return; }
		const addTrack = (value: unknown, reportFailure = true): boolean =>
			attempt(path, draft => { appendTracks(draft, [value]); }, true, reportFailure);
		const trackId = track.id;
		if (!Object.hasOwn(track, 'type') && typeof trackId === 'string') {
			const owner = exactSavedOwner(track, trackId);
			if (owner) {
				const label = hasSavedLabels(track) && values(track.labels).every(value => {
					const anchor = record(value)?.anchor;
					return (anchor === 'sample' || anchor === 'musical') && admitsLabelClock(anchor);
				});
				const repair = label ? inference.infer(track) : inference.recoverMediaType(index, trackId, owner, project);
				if (repair && addTrack({ ...candidate, type: repair.type }, false)) {
					note(`${path}.type`, repair.reason);
					return;
				}
			}
		}
		if (addTrack(candidate)) return;
		if (typeof trackId !== 'string' || !trackId.trim() || !['audio', 'label', 'video'].includes(String(track.type))) return;
		const defaultTrack = createSoundscaperProject({
			id: project.id, sampleRate: project.sampleRate, masterChannels: project.masterChannels,
			tracks: [{ id: trackId, type: track.type }],
		}).tracks[0];
		if (!addTrack(defaultTrack)) return;
		for (const field of Object.keys(candidate)) {
			if (['id', 'type', 'clipIds', 'laneGroupId', 'audioFreeze'].includes(field)) continue;
			if (field === 'labels' && Array.isArray(candidate.labels)) {
				restoreTrackLabels(values(candidate.labels), trackId, path, attempt, note,
					anchor => track.type === 'label' && admitsLabelClock(anchor) && exactSavedOwner(track, trackId) !== null);
				continue;
			}
			attempt(`${path}.${field}`, draft => {
				draft.tracks = values(draft.tracks).map(value => {
					const current = record(value)!;
					return current.id === track.id ? { ...current, [field]: candidate[field] } : current;
				});
			}, true);
		}
	}
}

function hasSavedLabels(track: DataRecord): boolean {
	return Array.isArray(track.labels) && !Object.hasOwn(track, 'clipIds');
}

function restoreTrackLabels(saved: readonly unknown[], trackId: string, trackPath: string, attempt: Admission,
	note: (path: string, reason: string) => void, admitsClock: (anchor: LabelAnchor) => boolean,
): void {
	let byId: ReadonlyMap<unknown, DataRecord | null> | undefined;
	restore(saved, 0);

	function restore(labels: readonly unknown[], start: number): void {
		const path = `${trackPath}.labels[${String(start)}]`;
		const append = (additions: readonly unknown[], reportFailure: boolean): boolean => attempt(path, draft => {
			draft.tracks = values(draft.tracks).map(value => {
				const current = record(value)!;
				return current.id === trackId ? { ...current, labels: [...values(current.labels), ...additions] } : current;
			});
		}, false, reportFailure);
		const label = labels.length === 1 ? record(labels[0]) : null;
		const repair = label && repairSavedLabel(label);
		if (label && repair && typeof label.id === 'string' && admitsClock(repair.anchor)) {
			byId ??= exactRecordIdIndex(saved.map(record).filter(candidate => candidate !== null));
			if (byId.get(label.id) === label && append([repair.value], false)) {
				if (repair.restoredAnchor) note(`${path}.anchor`, 'Restored a missing label anchor from its saved timing coordinates.');
				if (repair.restoredColor) note(`${path}.color`, 'Restored the automatic color for a label with no saved color.');
				return;
			}
		}
		if (append(labels, labels.length === 1) || labels.length <= 1) return;
		const middle = Math.floor(labels.length / 2);
		restore(labels.slice(0, middle), start);
		restore(labels.slice(middle), start + middle);
	}
}

function repairSavedLabel(label: DataRecord): LabelRepair | null {
	const inferredAnchor = savedLabelAnchor(label);
	const anchor = inferredAnchor ?? label.anchor;
	if (anchor !== 'sample' && anchor !== 'musical') return null;
	const restoredColor = !Object.hasOwn(label, 'color');
	if (!inferredAnchor && !restoredColor) return null;
	const value = { ...label, anchor, ...(restoredColor ? { color: 'auto' } : {}) };
	return { anchor, value, restoredAnchor: inferredAnchor !== null, restoredColor };
}

function savedLabelAnchor(label: DataRecord): LabelAnchor | null {
	if (Object.hasOwn(label, 'anchor')) return null;
	if (typeof label.startFrame === 'number' && typeof label.endFrame === 'number' && label.startBeat === null && label.endBeat === null) return 'sample';
	if (!Object.hasOwn(label, 'startFrame') && !Object.hasOwn(label, 'endFrame')
		&& record(label.startBeat) && record(label.endBeat)) return 'musical';
	return null;
}

function savedTrackSequenceClaims(value: unknown): ReadonlyMap<string, string | null> {
	const sequences = values(value).map(record).filter(sequence => sequence !== null);
	const sequencesById = exactRecordIdIndex(sequences);
	const claims = new Map<string, string | null>();
	for (const sequence of sequences) {
		const ids = new Set(values(sequence.trackIds));
		for (const candidate of values(sequence.trackNodes)) {
			const node = record(candidate);
			if (node?.kind === 'track') ids.add(node.id);
		}
		const owner = typeof sequence.id === 'string' && sequencesById.get(sequence.id) === sequence ? sequence.id : null;
		for (const id of ids) if (typeof id === 'string') claims.set(id, claims.has(id) ? null : owner);
	}
	return claims;
}

/** Prepare a display-only repair for joint admission with the saved hierarchy and mixer. */
export function repairSoundscaperRecoveryFolderPresentation(value: unknown): Readonly<{
	folders: readonly unknown[];
	resets: readonly FolderPresentationReset[];
}> | null {
	if (!Array.isArray(value) || value.length > TRACK_FOLDER_V12_LIMITS.maximumFolders) return null;
	const resets: FolderPresentationReset[] = [];
	const { minimumHeight, maximumHeight } = TRACK_FOLDER_V12_LIMITS;
	const folders = values(value).map((item, index) => {
		const folder = record(item);
		if (!folder) return item;
		const height = folder.height;
		let repaired = folder;
		if (!(typeof height === 'number' && Number.isSafeInteger(height) && height >= minimumHeight && height <= maximumHeight)) {
			resets.push({ index, field: 'height', reason: 'Reset an invalid track folder height to its default.' });
			repaired = { ...repaired, height: TRACK_FOLDER_V12_DEFAULTS.height };
		}
		if (typeof folder.collapsed !== 'boolean') {
			resets.push({ index, field: 'collapsed', reason: 'Reset an invalid track folder collapse flag to expanded.' });
			repaired = { ...repaired, collapsed: TRACK_FOLDER_V12_DEFAULTS.collapsed };
		}
		return repaired;
	});
	return resets.length ? { folders, resets } : null;
}

function trackWithoutRelationships(track: DataRecord): DataRecord {
	const candidate = { ...track };
	if (Object.hasOwn(candidate, 'clipIds')) candidate.clipIds = [];
	delete candidate.audioFreeze;
	candidate.laneGroupId = null;
	return candidate;
}

function trackSequenceOwners(raw: unknown, admitted: ReadonlySet<string>, tracks: readonly (DataRecord | null)[]): Map<unknown, string> {
	const owners = new Map<unknown, string>();
	const hierarchies: { id: string; nodes: unknown }[] = [];
	for (const value of values(raw)) {
		const sequence = record(value);
		if (!sequence || typeof sequence.id !== 'string' || !admitted.has(sequence.id)) continue;
		for (const id of values(sequence.trackIds)) if (!owners.has(id)) owners.set(id, sequence.id);
		hierarchies.push({ id: sequence.id, nodes: sequence.trackNodes });
	}
	if (tracks.every(track => typeof track?.id !== 'string' || owners.has(track.id))) return owners;

	// Restore missing projections before video clips are checked against their owning sequence.
	const hierarchyOwners = new Map<string, string | null>();
	for (const { id, nodes } of hierarchies) {
		try {
			for (const trackId of deriveTrackIdsV12(nodes)) {
				if (!owners.has(trackId)) hierarchyOwners.set(trackId, hierarchyOwners.has(trackId) ? null : id);
			}
		} catch { /* An invalid hierarchy cannot supply a missing track owner. */ }
	}
	for (const [id, owner] of hierarchyOwners) {
		if (owner !== null) owners.set(id, owner);
	}
	return owners;
}

function values(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
function record(value: unknown): DataRecord | null {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as DataRecord : null;
}
