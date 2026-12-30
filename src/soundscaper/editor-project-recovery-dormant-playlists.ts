/* SPDX-License-Identifier: AGPL-3.0-only */

import { exactRecordIdIndex } from '../common/editor/exact-record-id-index.ts';
import type { ProjectRecoveryReasonCode } from '../common/editor/project-recovery-reason.ts';
import { projectSafeInteger } from '../common/editor/project-validation-primitives.ts';
import { requireClipFadeShape } from '../common/editor/clip-fade-shape.ts';
import { AUDIO_EDITOR_COORDINATE_MAXIMUM_DENOMINATOR } from '../common/editor/timeline-coordinate-limits.ts';
import { normalizeRational } from '../common/editor/timeline-time.ts';
import { record, trackPlaylistName } from '../common/editor/track-playlist-records.ts';
import {
	createRecoveryTakeLaneInventoryProof, inferMissingRecoveryTakeLaneOrder, inferMissingRecoveryTakeLanes, repairSoundscaperRecoveryTakeMedia,
} from './editor-project-recovery-takes.ts';
import type { SoundscaperProjectRecoveryChange } from './editor-project-recovery-types.ts';
import { thrownValueMessage } from '../common/foundation/thrown-value-message.ts';

type DataRecord = Record<string, unknown>;
type PlaylistRecoveryChange = Required<SoundscaperProjectRecoveryChange>;

export function repairRecoveryPlaylistName(playlist: DataRecord): DataRecord {
	try { trackPlaylistName(playlist.name); return playlist; }
	catch { return { ...playlist, name: 'Recovered playlist' }; }
}

/** Restore dormant alternatives in their saved order, keeping the first admissible owner of a conflicting ID. */
export function restoreRecoveryDormantPlaylists(options: Readonly<{
	playlists: readonly unknown[];
	active: number;
	recoveredActive: DataRecord;
	availableSources: ReadonlyMap<string, number | null>;
	ownsCollection: boolean;
	path: string;
	admit(path: string, playlists: readonly unknown[], reportFailure: boolean, takeGraphs: readonly unknown[]): boolean;
	note(path: string, reason: string, reasonCode: ProjectRecoveryReasonCode): void;
}>): void {
	const { playlists, active, recoveredActive, availableSources, ownsCollection, path, admit, note } = options;
	const byId = ownsCollection ? exactRecordIdIndex(playlists.map(record).filter(playlist => playlist !== null)) : null;
	const accepted = new Map<number, unknown>([[active, recoveredActive]]);
	const candidates = playlists.flatMap((playlist, index) => {
		if (index === active) return [];
		const slot = `${path}.playlists[${index}]`;
		const dormant = record(playlist);
		const ownsPlaylist = dormant !== null && byId?.get(dormant.id) === dormant;
		const named = ownsPlaylist && record(dormant.state) ? repairRecoveryPlaylistName(dormant) : playlist;
		const repaired = repairDormantPlaylist(named, availableSources, slot, ownsPlaylist);
		return [{ index, slot, playlist: repaired?.playlist ?? named, renamed: named !== playlist, changes: repaired?.changes, takeGraph: repaired?.takeGraph }];
	});
	if (candidates.length) restore(candidates);

	function restore(range: typeof candidates): void {
		// Keep individual admission for short runs to limit failed attempts on heavily damaged collections.
		if (range.length > 1 && range.length <= 8) {
			for (const candidate of range) restore([candidate]);
			return;
		}
		for (const candidate of range) accepted.set(candidate.index, candidate.playlist);
		const surviving = playlists.flatMap((_, index) => accepted.has(index) ? [accepted.get(index)] : []);
		if (admit(range[0]!.slot, surviving, range.length === 1, range.flatMap(({ takeGraph }) => takeGraph ? [takeGraph] : []))) {
			for (const { slot, renamed, changes } of range) {
				if (renamed) note(`${slot}.name`, 'Reset an invalid dormant playlist name.', 'data-reset');
				for (const change of changes ?? []) note(change.path, change.reason, change.reasonCode);
			}
			return;
		}
		for (const { index } of range) accepted.delete(index);
		if (range.length === 1) return;
		const middle = Math.floor(range.length / 2);
		restore(range.slice(0, middle));
		restore(range.slice(middle));
	}
}

function repairDormantPlaylist(value: unknown, availableSources: ReadonlyMap<string, number | null>, path: string, ownsPlaylist: boolean):
	Readonly<{ playlist: DataRecord; changes: readonly PlaylistRecoveryChange[]; takeGraph?: readonly unknown[] }> | null {
	const playlist = record(value);
	const state = record(playlist?.state);
	if (!state || !Array.isArray(state.clips) || !Array.isArray(state.takeGroups)) return null;
	const changes: PlaylistRecoveryChange[] = [];
	const savedClips: readonly unknown[] = state.clips;
	const records = savedClips.map(record);
	const clipById = exactRecordIdIndex(records.filter(clip => clip !== null));
	const clips: unknown[] = [];
	savedClips.forEach((value, index) => {
		const clip = records[index];
		const sourceId = clip?.sourceId;
		const clipPath = `${path}.state.clips[${index}]`;
		const sourceFrames = typeof sourceId === 'string' ? availableSources.get(sourceId) : undefined;
		const ownsClip = clip?.kind === 'audio' && typeof clip.id === 'string' && clip.id.length > 0 && clipById.get(clip.id) === clip;
		if (sourceFrames === undefined && (typeof sourceId === 'string' || ownsClip)) {
			changes.push({ path: clipPath, reason: 'Removed a playlist clip whose media is unavailable.', reasonCode: 'clip-media-unavailable' });
			return;
		}
		// A duplicate ID cannot identify which saved clip to omit.
		if (!ownsClip) {
			clips.push(value);
			return;
		}
		try {
			const start = projectSafeInteger(clip.sourceStartFrame, 0, `${clipPath}.sourceStartFrame`);
			const duration = projectSafeInteger(clip.sourceDurationFrames, 1, `${clipPath}.sourceDurationFrames`);
			if (typeof sourceFrames === 'number') {
				const remaining = sourceFrames - start - duration;
				if (remaining < 0) throw new RangeError('The clip exceeds its verified source bounds.');
				if (projectSafeInteger(clip.trimStartFrames, 0, `${clipPath}.trimStartFrames`) > start
					|| projectSafeInteger(clip.trimEndFrames, 0, `${clipPath}.trimEndFrames`) > remaining) {
					throw new RangeError('The clip trim exceeds its verified source bounds.');
				}
			}
			if (clip.anchor === 'musical' && clip.musicalExtent === 'beat') {
				assertDormantBeatExtent(clip.musicalDurationBeats, `${clipPath}.musicalDurationBeats`);
			} else if (clip.anchor === 'sample' || (clip.anchor === 'musical' && clip.musicalExtent === 'fixedSamples')) {
				projectSafeInteger(clip.durationFrames, 1, `${clipPath}.durationFrames`);
			}
		}
		catch (error) {
			const message = thrownValueMessage(error);
			changes.push({ path: clipPath, reason: `Removed an invalid playlist clip: ${message}`, reasonCode: 'data-reset' });
			return;
		}
		let repaired = clip;
		for (const field of ['fadeInShape', 'fadeOutShape'] as const) {
			if (clip[field] === undefined) continue;
			try { requireClipFadeShape(clip[field], field); }
			catch {
				if (repaired === clip) repaired = { ...clip };
				delete repaired[field];
				changes.push({ path: `${clipPath}.${field}`, reason: 'Restored a linear playlist fade after finding an invalid shape.',
					reasonCode: 'data-reset' });
			}
		}
		clips.push(repaired);
	});
	const groupSlots: number[] | undefined = ownsPlaylist ? [] : undefined;
	const takePath = `${path}.state.takeGroups`;
	const takeGroups = repairSoundscaperRecoveryTakeMedia(state.takeGroups, availableSources, takePath,
		(path, reason, reasonCode) => { changes.push({ path, reason, reasonCode }); }, groupSlots);
	let repairedTakeGraph = false;
	let proveLaneInventory: ReturnType<typeof createRecoveryTakeLaneInventoryProof> | undefined;
	if (groupSlots) for (const [index, value] of takeGroups.entries()) {
		const group = record(value);
		if (!group) continue;
		const groupPath = `${takePath}[${groupSlots[index]}]`;
		const laneOrder = inferMissingRecoveryTakeLaneOrder(group);
		if (laneOrder) {
			takeGroups[index] = { ...group, laneOrder };
			changes.push({ path: `${groupPath}.laneOrder`, reason: 'Rebuilt the missing take lane order from the saved lanes.', reasonCode: 'data-reset' });
		} else {
			const lanes = inferMissingRecoveryTakeLanes(group);
			if (!lanes || !(proveLaneInventory ??= createRecoveryTakeLaneInventoryProof(state.takeGroups))(group, lanes)) continue;
			takeGroups[index] = { ...group, lanes };
			changes.push({ path: `${groupPath}.lanes`, reason: 'Rebuilt the missing take lanes from the saved lane order.', reasonCode: 'data-reset' });
		}
		repairedTakeGraph = true;
	}
	if (!changes.length || (!clips.length && !takeGroups.length)) return null;
	return { playlist: { ...playlist, state: { ...state, clips, takeGroups } }, changes, ...(!!repairedTakeGraph && { takeGraph: takeGroups }) };
}

function assertDormantBeatExtent(value: unknown, path: string): void {
	const duration = record(value);
	const num = projectSafeInteger(duration?.num, 1, `${path}.num`);
	const den = projectSafeInteger(duration?.den, 1, `${path}.den`);
	const reduced = normalizeRational({ num, den }, { maximumDenominator: AUDIO_EDITOR_COORDINATE_MAXIMUM_DENOMINATOR });
	if (reduced.num !== num || reduced.den !== den) throw new RangeError(`${path} must be canonically reduced.`);
}
