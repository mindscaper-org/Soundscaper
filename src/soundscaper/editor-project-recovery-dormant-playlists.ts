/* SPDX-License-Identifier: AGPL-3.0-only */

import { exactRecordIdIndex } from '../common/editor/exact-record-id-index.ts';
import type { ProjectRecoveryReasonCode } from '../common/editor/project-recovery-reason.ts';
import { projectSafeInteger } from '../common/editor/project-validation-primitives.ts';
import { AUDIO_EDITOR_COORDINATE_MAXIMUM_DENOMINATOR } from '../common/editor/timeline-coordinate-limits.ts';
import { normalizeRational } from '../common/editor/timeline-time.ts';
import { record, trackPlaylistName } from '../common/editor/track-playlist-records.ts';
import { repairSoundscaperRecoveryTakeMedia } from './editor-project-recovery-takes.ts';
import type { SoundscaperProjectRecoveryChange } from './editor-project-recovery-types.ts';

type DataRecord = Record<string, unknown>;
type PlaylistOmission = Required<SoundscaperProjectRecoveryChange>;

export function repairRecoveryPlaylistName(playlist: DataRecord): DataRecord {
	try { trackPlaylistName(playlist.name); return playlist; }
	catch { return { ...playlist, name: 'Recovered playlist' }; }
}

/** Restore dormant alternatives in their saved order, keeping the first admissible owner of a conflicting ID. */
export function restoreRecoveryDormantPlaylists(options: Readonly<{
	playlists: readonly unknown[];
	active: number;
	recoveredActive: DataRecord;
	availableSources: ReadonlySet<string>;
	ownsCollection: boolean;
	path: string;
	admit(path: string, playlists: readonly unknown[], reportFailure: boolean): boolean;
	note(path: string, reason: string, reasonCode: ProjectRecoveryReasonCode): void;
}>): void {
	const { playlists, active, recoveredActive, availableSources, ownsCollection, path, admit, note } = options;
	const byId = ownsCollection ? exactRecordIdIndex(playlists.map(record).filter(playlist => playlist !== null)) : null;
	const accepted = new Map<number, unknown>([[active, recoveredActive]]);
	const candidates = playlists.flatMap((playlist, index) => {
		if (index === active) return [];
		const slot = `${path}.playlists[${String(index)}]`;
		const dormant = record(playlist);
		const named = dormant && byId?.get(dormant.id) === dormant && record(dormant.state) ? repairRecoveryPlaylistName(dormant) : playlist;
		const repaired = repairDormantPlaylist(named, availableSources, slot);
		return [{ index, slot, playlist: repaired?.playlist ?? named, renamed: named !== playlist, omissions: repaired?.omissions }];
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
		if (admit(range[0]!.slot, surviving, range.length === 1)) {
			for (const { slot, renamed, omissions } of range) {
				if (renamed) note(`${slot}.name`, 'Reset an invalid dormant playlist name.', 'data-reset');
				for (const change of omissions ?? []) note(change.path, change.reason, change.reasonCode);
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

function repairDormantPlaylist(value: unknown, availableSources: ReadonlySet<string>, path: string):
	Readonly<{ playlist: DataRecord; omissions: readonly PlaylistOmission[] }> | null {
	const playlist = record(value);
	const state = record(playlist?.state);
	if (!state || !Array.isArray(state.clips) || !Array.isArray(state.takeGroups)) return null;
	const omissions: PlaylistOmission[] = [];
	const savedClips: readonly unknown[] = state.clips;
	const records = savedClips.map(record);
	const clipById = exactRecordIdIndex(records.filter(clip => clip !== null));
	const clips = savedClips.filter((_, index) => {
		const clip = records[index];
		const sourceId = clip?.sourceId;
		const clipPath = `${path}.state.clips[${String(index)}]`;
		if (typeof sourceId === 'string' && !availableSources.has(sourceId)) {
			omissions.push({ path: clipPath, reason: 'Removed a playlist clip whose media is unavailable.', reasonCode: 'clip-media-unavailable' });
			return false;
		}
		// A duplicate ID cannot identify which saved clip to omit.
		if (clip?.kind !== 'audio' || typeof clip.id !== 'string' || !clip.id || clipById.get(clip.id) !== clip) return true;
		try {
			projectSafeInteger(clip.sourceStartFrame, 0, `${clipPath}.sourceStartFrame`);
			projectSafeInteger(clip.sourceDurationFrames, 1, `${clipPath}.sourceDurationFrames`);
			if (clip.anchor === 'musical' && clip.musicalExtent === 'beat') {
				assertDormantBeatExtent(clip.musicalDurationBeats, `${clipPath}.musicalDurationBeats`);
			} else if (clip.anchor === 'sample' || (clip.anchor === 'musical' && clip.musicalExtent === 'fixedSamples')) {
				projectSafeInteger(clip.durationFrames, 1, `${clipPath}.durationFrames`);
			}
		}
		catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			omissions.push({ path: clipPath, reason: `Removed an invalid playlist clip: ${message}`, reasonCode: 'data-reset' });
			return false;
		}
		return true;
	});
	const takeGroups = repairSoundscaperRecoveryTakeMedia(state.takeGroups, availableSources, `${path}.state.takeGroups`,
		(path, reason, reasonCode) => { omissions.push({ path, reason, reasonCode }); });
	if (!omissions.length || (!clips.length && !takeGroups.length)) return null;
	return { playlist: { ...playlist, state: { ...state, clips, takeGroups } }, omissions };
}

function assertDormantBeatExtent(value: unknown, path: string): void {
	const duration = record(value);
	const num = projectSafeInteger(duration?.num, 1, `${path}.num`);
	const den = projectSafeInteger(duration?.den, 1, `${path}.den`);
	const reduced = normalizeRational({ num, den }, { maximumDenominator: AUDIO_EDITOR_COORDINATE_MAXIMUM_DENOMINATOR });
	if (reduced.num !== num || reduced.den !== den) throw new RangeError(`${path} must be canonically reduced.`);
}
