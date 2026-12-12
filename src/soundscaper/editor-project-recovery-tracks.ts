/* SPDX-License-Identifier: AGPL-3.0-only */

import { TRACK_FOLDER_V12_DEFAULTS, TRACK_FOLDER_V12_LIMITS } from '../common/editor/track-folder-v12.ts';
import { deriveTrackIdsV12 } from '../common/editor/track-hierarchy-v12.ts';
import { createSoundscaperProject, type SoundscaperProject } from './editor-project.ts';

type DataRecord = Record<string, unknown>;
type Admission = (path: string, update: (draft: DataRecord) => void, relationships?: boolean, reportFailure?: boolean) => boolean;

/** Restore track controls before clips, folders, lane groups, and freeze state are reattached. */
export function restoreSoundscaperRecoveryTracks(
	raw: DataRecord, project: SoundscaperProject, attempt: Admission,
	note: (path: string, reason: string, reasonCode: 'track-removed') => void,
): void {
	const tracks = values(raw.tracks).map(record);
	const candidates = tracks.map(track => track && trackWithoutRelationships(track));
	const sequences = new Set(project.sequences.map(sequence => sequence.id));
	const owners = trackSequenceOwners(raw.sequences, sequences, tracks);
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
	if (candidates.length > 1 && candidates.every(candidate => candidate !== null)
		&& attempt('tracks', draft => { appendTracks(draft, candidates); }, true, false)) return;

	for (const [index, track] of tracks.entries()) {
		const candidate = candidates[index];
		const path = `tracks[${String(index)}]`;
		if (!track || !candidate) { note(path, 'Removed an invalid track.', 'track-removed'); continue; }
		const addTrack = (value: unknown): boolean => attempt(path, draft => { appendTracks(draft, [value]); }, true);
		if (addTrack(candidate)) continue;
		if (typeof track.id !== 'string' || !track.id.trim() || !['audio', 'label', 'video'].includes(String(track.type))) continue;
		const defaultTrack = createSoundscaperProject({
			id: project.id, sampleRate: project.sampleRate, masterChannels: project.masterChannels,
			tracks: [{ id: track.id, type: track.type }],
		}).tracks[0];
		if (!addTrack(defaultTrack)) continue;
		for (const field of Object.keys(candidate)) {
			if (['id', 'type', 'clipIds', 'laneGroupId', 'audioFreeze'].includes(field)) continue;
			if (field === 'labels' && Array.isArray(candidate.labels)) {
				const restoreLabels = (labels: readonly unknown[], start: number): void => {
					const admitted = attempt(`${path}.labels[${String(start)}]`, draft => {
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
			attempt(`${path}.${field}`, draft => {
				draft.tracks = values(draft.tracks).map(value => {
					const current = record(value)!;
					return current.id === track.id ? { ...current, [field]: candidate[field] } : current;
				});
			}, true);
		}
	}
}

/** Prepare a display-only repair for joint admission with the saved hierarchy and mixer. */
export function repairSoundscaperRecoveryFolderHeights(value: unknown): Readonly<{
	folders: readonly unknown[];
	resetSlots: readonly number[];
}> | null {
	if (!Array.isArray(value) || value.length > TRACK_FOLDER_V12_LIMITS.maximumFolders) return null;
	const resetSlots: number[] = [];
	const { minimumHeight, maximumHeight } = TRACK_FOLDER_V12_LIMITS;
	const folders = values(value).map((item, index) => {
		const folder = record(item);
		if (!folder) return item;
		const height = folder.height;
		if (typeof height === 'number' && Number.isSafeInteger(height) && height >= minimumHeight && height <= maximumHeight) return item;
		resetSlots.push(index);
		return { ...folder, height: TRACK_FOLDER_V12_DEFAULTS.height };
	});
	return resetSlots.length ? { folders, resetSlots } : null;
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
